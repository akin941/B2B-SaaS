/**
 * `pnpm db:check --base <ref>`: red when a migration would break the previous version of the
 * application. Needs the Compose database; see infra/README.md. Exit 0 passed, 1 findings,
 * 2 could not check.
 */
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  discoverMigrations,
  findMigrationRoots,
  headerLines,
  migrateToLatest,
  MigrationError,
  type MigrationFile,
} from '../../../packages/db/src/migrate/index.ts';
import {
  createScratchDatabase,
  disposedAfter,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { differences, forbiddenViews, incompatibilities, type Finding } from './compare.ts';
import { readBase, type Base } from './git.ts';
import { takeSnapshot, type Snapshot } from './snapshot.ts';
import { withUnseenRows } from './unseen-rows.ts';

/** A header line of a file that changes something on purpose. */
const ANNOTATION = /^-- (contract|isolation): (\S+\.sql) covers (.+?) -- (\S.*?)\r?$/;

interface NewFile {
  file: MigrationFile;
  path: string;
  /** A valid annotation: a file has one of the two kinds at most. */
  annotation?: { kind: 'contract' | 'isolation'; text: string; covers: Set<string> };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A migration that fails is a finding. Anything else means the check could not run. */
function finding(error: unknown): string {
  if (error instanceof MigrationError && error.kind !== 'wrong-role') return error.message;
  throw error;
}

async function apply(database: ScratchDb, roots: string[]): Promise<void> {
  const connection = localConnection({ role: 'app_owner', database: database.name });
  // Verbose: a scratch database holds nothing but what the repository's files put there.
  await migrateToLatest({ connection, roots, log: () => undefined, verbose: true });
}

async function snapshotOf(database: ScratchDb): Promise<Snapshot> {
  const client = await database.connect('app_owner');
  try {
    return await takeSnapshot(client);
  } finally {
    await client.end();
  }
}

async function withScratch<T>(work: (database: ScratchDb) => Promise<T>): Promise<T> {
  const database = await createScratchDatabase();
  return disposedAfter(
    () => work(database),
    () => database.drop(),
  );
}

/** Writes files by their repository paths under `directory`, and returns its migration roots. */
async function stage(directory: string, files: Iterable<[string, Buffer]>): Promise<string[]> {
  await mkdir(directory, { recursive: true });
  for (const [path, content] of files) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  return findMigrationRoots(directory);
}

const stamp = (path: string) => basename(path).slice(0, 14);

/** Existing files are frozen; new ones come after everything the target branch has. */
function staticProblems(base: Base, head: Map<string, Buffer>, superseded: Set<string>): string[] {
  const problems: string[] = [];
  for (const [path, content] of base.previous) {
    const now = head.get(path);
    if (!now) problems.push(`migration of the previous version was removed: ${path}`);
    else if (!now.equals(content)) {
      problems.push(`migration of the previous version was edited: ${path}`);
    }
  }
  const latest = [...base.previous.keys(), ...base.tip.keys()].map(stamp).sort().at(-1) ?? '';
  for (const [path, content] of head) {
    if (base.previous.has(path)) continue;
    const onTip = base.tip.get(path);
    if (onTip?.equals(content)) continue;
    if (onTip) problems.push(`the target branch has a different file of this name: ${path}`);
    else if (stamp(path) <= latest && !superseded.has(basename(path))) {
      problems.push(`new migration ${path} must have a timestamp later than ${latest}`);
    }
  }
  return problems;
}

/** An isolation change and a removal of the same object are accepted separately. */
const sourceKey = ({ rule, object }: Finding) => `${rule} ${object}`;

/**
 * The new files one at a time, on a database at the previous version. `step` is called for each
 * with the function that applies it. Returns the files the runner leaves out on such a database.
 */
async function oneByOne(
  database: ScratchDb,
  directory: string,
  base: Base,
  added: NewFile[],
  step: (next: NewFile, run: () => Promise<void>) => Promise<void>,
): Promise<Set<NewFile>> {
  const latest = [...base.previous.keys()].map(stamp).sort().at(-1) ?? '';
  const superseded = new Set(added.flatMap((next) => next.file.supersedes ?? []));
  const content = (next: NewFile): [string, Buffer] => [next.path, Buffer.from(next.file.sql)];
  await apply(database, await stage(directory, base.previous));
  const left = new Set<NewFile>();
  for (const next of added) {
    // The runner leaves this one out; it is staged with the file that supersedes it.
    if (superseded.has(next.file.name) && stamp(next.path) <= latest) {
      left.add(next);
      continue;
    }
    const staged = added.filter(
      (other) => other === next || other.file.name === next.file.supersedes,
    );
    await step(next, async () => apply(database, await stage(directory, staged.map(content))));
  }
  return left;
}

/** New files that read or write rows their role cannot see. The first failure ends the walk. */
async function unseenRows(directory: string, base: Base, added: NewFile[]): Promise<string[]> {
  const problems: string[] = [];
  let running = '';
  await withScratch((database) =>
    oneByOne(database, directory, base, added, async (next, run) => {
      running = next.path;
      const wrong = await withUnseenRows(database, run, next.file.sql);
      problems.push(...wrong.map((text) => `${running}: ${text}`));
    }),
  ).catch((error: unknown) => {
    problems.push(`${running}: ${finding(error)}`);
  });
  return problems;
}

/**
 * For each object, the new files that changed it in a way that matters: applied one at a time on
 * top of the previous version, each step is judged against that version and against the step
 * before it, so doing the same thing again counts again.
 */
async function sourcesOf(
  directory: string,
  base: Base,
  added: NewFile[],
): Promise<{ sources: Map<string, Set<NewFile>>; left: Set<NewFile> }> {
  return withScratch(async (database) => {
    const sources = new Map<string, Set<NewFile>>();
    let previous: Snapshot | undefined;
    let before: Snapshot | undefined;
    let seen = new Set<string>();
    const left = await oneByOne(database, directory, base, added, async (next, run) => {
      previous ??= await snapshotOf(database);
      before ??= previous;
      await run();
      const after = await snapshotOf(database);
      const total = incompatibilities(previous, after);
      const changed = [
        ...total.filter((f) => !seen.has(f.text)),
        ...incompatibilities(before, after),
      ];
      for (const finding of changed) {
        const key = sourceKey(finding);
        sources.set(key, (sources.get(key) ?? new Set()).add(next));
      }
      seen = new Set(total.map((f) => f.text));
      before = after;
    });
    return { sources, left };
  });
}

/** Annotations: each names an earlier migration and the objects it changes. */
function annotate(base: Base, added: NewFile[], problems: string[]): void {
  const previous = [...base.previous.keys()].map((path) => basename(path));
  for (const next of added) {
    const lines = headerLines(next.file.sql).filter((l) => !l.startsWith('-- supersedes:'));
    const [first, another] = lines;
    if (first === undefined) continue;
    if (another !== undefined) {
      problems.push(
        `${next.path}: one contract or isolation line per file; to have both, split it into two files`,
      );
      continue;
    }
    const [, kind, target = '', objects = '', reason = ''] = ANNOTATION.exec(first) ?? [];
    if (kind !== 'contract' && kind !== 'isolation') {
      problems.push(
        `${next.path}: malformed annotation, expected ` +
          '"-- contract|isolation: <file> covers <kind> <name>[; …] -- <reason>"',
      );
      continue;
    }
    // On the base branch, or earlier in this change: a promotion carries both halves.
    const earlier = added.some((o) => o.file.name === target && target < next.file.name);
    if (!previous.includes(target) && !earlier) {
      problems.push(
        `${next.path}: ${kind} annotation names ${target}, not in the previous version ` +
          'nor earlier in this change',
      );
      continue;
    }
    const covers = new Set(objects.split(';').map((object) => object.trim()));
    next.annotation = { kind, text: `${target} covers ${objects} -- ${reason}`, covers };
  }
}

const HEADINGS = {
  contract: { log: 'accepted', summary: 'accepted contract findings' },
  isolation: { log: 'accepted isolation change', summary: 'accepted isolation changes' },
};

/** Accepted findings are never silent: the log and the CI job summary show them on every run. */
async function report(kind: 'contract' | 'isolation', accepted: string[]): Promise<void> {
  const heading = HEADINGS[kind];
  for (const line of accepted) console.log(`db:check: ${heading.log}: ${line}`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (accepted.length === 0 || summary === undefined || summary === '') return;
  const list = accepted.map((line) => `- ${line}`).join('\n');
  await appendFile(summary, `### db:check: ${heading.summary}\n\n${list}\n\n`);
}

/**
 * An entry that matches nothing its own file does is a mistake, or an allowance for later. A file
 * the runner leaves out on the previous version is not judged.
 */
function unusedEntries(
  added: NewFile[],
  sources: Map<string, Set<NewFile>>,
  left: Set<NewFile>,
): string[] {
  return added
    .filter((next) => !left.has(next))
    .flatMap((next) => {
      const done = new Set(
        [...sources]
          .filter(([, files]) => files.has(next))
          .map(([key]) => key.slice(key.indexOf(' ') + 1)),
      );
      return [...(next.annotation?.covers ?? [])]
        .filter((entry) => !done.has(entry))
        .map((entry) => `${next.path}: covers "${entry}", which matches nothing this file does`);
    });
}

async function judge(
  directory: string,
  base: Base,
  added: NewFile[],
  findings: Finding[],
  problems: string[],
): Promise<void> {
  const annotated = added.some((next) => next.annotation !== undefined);
  const { sources, left } = annotated
    ? await sourcesOf(directory, base, added)
    : { sources: new Map<string, Set<NewFile>>(), left: new Set<NewFile>() };
  const accepted = { contract: [] as string[], isolation: [] as string[] };
  const open = { contract: new Set<string>(), isolation: new Set<string>() };
  for (const finding of findings) {
    const { object, text, rule } = finding;
    if (rule === 'never') {
      problems.push(text);
      continue;
    }
    const files = [...(sources.get(sourceKey(finding)) ?? [])];
    const covered =
      files.length > 0 &&
      files.every((f) => f.annotation?.kind === rule && f.annotation.covers.has(object));
    if (covered) {
      const by = files.map((f) => `${f.path}: ${String(f.annotation?.text)}`).join(', ');
      accepted[rule].push(`${text} (${by})`);
    } else {
      problems.push(text);
      open[rule].add(object);
    }
  }
  problems.push(...unusedEntries(added, sources, left));
  for (const rule of ['contract', 'isolation'] as const) {
    await report(rule, accepted[rule]);
    if (open[rule].size === 0) continue;
    console.log(
      `db:check: to do this on purpose, each file that does it starts with "-- ${rule}: ` +
        `<earlier migration> covers <objects> -- <reason>"; objects: ${[...open[rule]].join('; ')}`,
    );
  }
}

async function check(repository: string, ref: string, temporary: string): Promise<number> {
  const base = readBase(repository, ref);
  console.log(`db:check: base ${ref}, previous version ${base.mergeBase.slice(0, 12)}`);
  const problems: string[] = [];
  const done = () => {
    for (const problem of problems) console.log(`db:check: problem: ${problem}`);
    if (problems.length > 0) {
      console.log(`db:check: FAILED (${String(problems.length)} problem(s))`);
    }
    return problems.length > 0 ? 1 : 0;
  };

  let roots: string[];
  let files: MigrationFile[];
  try {
    roots = await findMigrationRoots(repository);
    files = await discoverMigrations(roots);
  } catch (error) {
    problems.push(finding(error));
    return done();
  }
  const pathOf = (file: MigrationFile) => relative(repository, file.path).split(sep).join('/');
  const head = new Map<string, Buffer>();
  for (const file of files) head.set(pathOf(file), await readFile(file.path));

  // Comparing a commit with itself would pass anything it holds. Fine only while files are being
  // written, or when there is no migration yet to protect.
  const written =
    head.size !== base.previous.size ||
    [...head].some(([path, content]) => !base.previous.get(path)?.equals(content));
  if (base.mergeBase === base.head && base.previous.size > 0 && !written) {
    // A push of a new branch: every commit on it is the base's. Never so for next or main, which
    // are compared with what was there before the push.
    const branch = process.env['GITHUB_REF_NAME'] ?? '';
    if (process.env['GITHUB_EVENT_NAME'] === 'push' && !['next', 'main'].includes(branch)) {
      console.log(`db:check: nothing to check: ${branch} has no commits of its own beyond ${ref}`);
      return 0;
    }
    throw new Error(
      `base ${ref} is the commit under check, so nothing would be compared; ` +
        'name an earlier one (for example HEAD~1)',
    );
  }

  const added: NewFile[] = files
    .filter((file) => !base.previous.has(pathOf(file)))
    .map((file) => ({ file, path: pathOf(file) }));
  const superseded = new Set(added.flatMap((next) => next.file.supersedes ?? []));
  problems.push(...staticProblems(base, head, superseded));
  annotate(base, added, problems);

  const fromZero = await withScratch(async (database) => {
    await apply(database, roots);
    return snapshotOf(database);
  }).catch((error: unknown) => {
    problems.push(`from zero: ${finding(error)}`);
    return undefined;
  });

  // Only where the files apply at all: otherwise the failure is reported above already.
  if (fromZero) problems.push(...(await unseenRows(join(temporary, 'unseen'), base, added)));

  const previousRoots = await stage(join(temporary, 'previous'), base.previous);
  await withScratch(async (database) => {
    await apply(database, previousRoots);
    const before = await snapshotOf(database);
    await apply(database, roots);
    const after = await snapshotOf(database);

    if (fromZero) {
      const ignoreColumnOrder = superseded.size > 0;
      for (const key of differences(fromZero, after, { ignoreColumnOrder })) {
        problems.push(`from zero and from the previous version differ: ${key}`);
      }
    }
    const listFile = join(repository, 'scripts/ci/check-migrations/allowed-views.txt');
    const listed = existsSync(listFile) ? (await readFile(listFile, 'utf8')).split(/\s+/) : [];
    problems.push(...forbiddenViews(after, listed));
    await judge(join(temporary, 'steps'), base, added, incompatibilities(before, after), problems);
  }).catch((error: unknown) => {
    problems.push(`from the previous version: ${finding(error)}`);
  });

  // A repair must also work on the database it is for: one that ran everything but the file.
  for (const name of superseded) {
    const without = [...base.previous].filter(([path]) => basename(path) !== name);
    if (without.length === base.previous.size || !fromZero) continue;
    await withScratch(async (database) => {
      await apply(database, await stage(join(temporary, `without-${name}`), without));
      await apply(database, roots);
      const repaired = await snapshotOf(database);
      for (const key of differences(fromZero, repaired, { ignoreColumnOrder: true })) {
        problems.push(`a database that never ran ${name} differs: ${key}`);
      }
    }).catch((error: unknown) => {
      problems.push(`a database that never ran ${name}: ${finding(error)}`);
    });
  }

  const status = done();
  if (status === 0) {
    console.log(
      `db:check: passed (${String(files.length)} migration(s), ${String(added.length)} new)`,
    );
  }
  return status;
}

const temporary = await mkdtemp(join(tmpdir(), 'db-check-'));
try {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, repo: { type: 'string' } },
  });
  if (values.base === undefined || values.base === '') {
    throw new Error('usage: pnpm db:check --base <ref>');
  }
  process.exitCode = await check(resolve(values.repo ?? repositoryRoot), values.base, temporary);
} catch (error) {
  console.error(`db:check: could not check: ${message(error)}`);
  process.exitCode = 2;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
