/**
 * `pnpm db:check --base <ref>`: red when a migration would break the previous version of the
 * application. Needs the Compose database; see infra/README.md. Exit 0 passed, 1 findings,
 * 2 could not check.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { localConnection, repositoryRoot } from '../../../packages/db/src/local-env.ts';
import {
  discoverMigrations,
  findMigrationRoots,
  migrateToLatest,
  type MigrationFile,
} from '../../../packages/db/src/migrate/index.ts';
import {
  createScratchDatabase,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { differences, forbiddenViews, incompatibilities } from './compare.ts';
import { readBase, type Base } from './git.ts';
import { takeSnapshot, type Snapshot } from './snapshot.ts';

const CONTRACT = /^-- contract: (\S+\.sql) -- (\S.*?)\r?$/m;

interface NewFile {
  file: MigrationFile;
  path: string;
  /** The reason of a valid contract annotation on the first line. */
  contract?: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function apply(database: ScratchDb, roots: string[]): Promise<void> {
  const connection = localConnection({ role: 'app_owner', database: database.name });
  await migrateToLatest({ connection, roots, log: () => undefined });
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
  try {
    return await work(database);
  } finally {
    await database.drop();
  }
}

/** Writes files by their repository paths under `directory`, and returns its migration roots. */
async function stage(directory: string, files: Iterable<[string, Buffer]>): Promise<string[]> {
  for (const [path, content] of files) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  return findMigrationRoots(directory);
}

/** Existing files are frozen; new ones come after everything the target branch has. */
function staticProblems(base: Base, head: Map<string, Buffer>): string[] {
  const problems: string[] = [];
  for (const [path, content] of base.previous) {
    const now = head.get(path);
    if (!now) problems.push(`migration of the previous version was removed: ${path}`);
    else if (!now.equals(content)) {
      problems.push(`migration of the previous version was edited: ${path}`);
    }
  }
  const stamp = (path: string) => basename(path).slice(0, 14);
  const latest = [...base.previous.keys(), ...base.tip.keys()].map(stamp).sort().at(-1) ?? '';
  for (const [path, content] of head) {
    if (base.previous.has(path)) continue;
    const onTip = base.tip.get(path);
    if (onTip?.equals(content)) continue;
    if (onTip) problems.push(`the target branch has a different file of this name: ${path}`);
    else if (stamp(path) <= latest) {
      problems.push(`new migration ${path} must have a timestamp later than ${latest}`);
    }
  }
  return problems;
}

/**
 * Which new file introduced each finding, found by applying the new files one at a time on top of
 * the previous version. A finding is always judged against the previous version, not the step.
 */
async function introducedBy(
  directory: string,
  base: Base,
  added: NewFile[],
): Promise<Map<string, NewFile>> {
  return withScratch(async (database) => {
    const roots = await stage(directory, base.previous);
    await apply(database, roots);
    const previous = await snapshotOf(database);
    const introduced = new Map<string, NewFile>();
    let seen = new Set<string>();
    for (const next of added) {
      await apply(database, await stage(directory, [[next.path, Buffer.from(next.file.sql)]]));
      const now = new Set(incompatibilities(previous, await snapshotOf(database)));
      for (const finding of now) if (!seen.has(finding)) introduced.set(finding, next);
      seen = now;
    }
    return introduced;
  });
}

async function check(repository: string, ref: string, temporary: string): Promise<number> {
  const base = readBase(repository, ref);
  console.log(`db:check: base ${ref}, previous version ${base.mergeBase.slice(0, 12)}`);
  const problems: string[] = [];

  const roots = await findMigrationRoots(repository);
  const files = await discoverMigrations(roots);
  const pathOf = (file: MigrationFile) => relative(repository, file.path).split(sep).join('/');
  const head = new Map<string, Buffer>();
  for (const file of files) head.set(pathOf(file), await readFile(file.path));
  problems.push(...staticProblems(base, head));

  const previousNames = new Set([...base.previous.keys()].map((path) => basename(path)));
  const added: NewFile[] = [];
  for (const file of files) {
    const path = pathOf(file);
    if (base.previous.has(path)) continue;
    const next: NewFile = { file, path };
    const annotation = CONTRACT.exec(file.sql.split('\n', 1)[0] ?? '');
    if (annotation) {
      const [, target = '', reason = ''] = annotation;
      if (previousNames.has(target)) next.contract = `${target} -- ${reason}`;
      else
        problems.push(`${path}: contract annotation names ${target}, not in the previous version`);
    }
    added.push(next);
  }

  const fromZero = await withScratch(async (database) => {
    await apply(database, roots);
    return snapshotOf(database);
  }).catch((error: unknown) => {
    problems.push(`from zero: ${message(error)}`);
    return undefined;
  });

  const previousRoots = await stage(join(temporary, 'previous'), base.previous);
  await withScratch(async (database) => {
    await apply(database, previousRoots);
    const before = await snapshotOf(database);
    await apply(database, roots);
    const after = await snapshotOf(database);

    if (fromZero) {
      for (const key of differences(fromZero, after)) {
        problems.push(`from zero and from the previous version differ: ${key}`);
      }
    }
    const listFile = join(repository, 'scripts/ci/check-migrations/allowed-views.txt');
    const listed = existsSync(listFile) ? (await readFile(listFile, 'utf8')).split(/\s+/) : [];
    problems.push(...forbiddenViews(after, listed));

    const findings = incompatibilities(before, after);
    const annotated = added.some((next) => next.contract !== undefined);
    const introduced = annotated
      ? await introducedBy(join(temporary, 'steps'), base, added)
      : new Map<string, NewFile>();
    for (const finding of findings) {
      const source = introduced.get(finding);
      if (source?.contract === undefined) problems.push(finding);
      else console.log(`db:check: accepted: ${finding} (${source.path}: ${source.contract})`);
    }
  }).catch((error: unknown) => {
    problems.push(`from the previous version: ${message(error)}`);
  });

  for (const problem of problems) console.log(`db:check: problem: ${problem}`);
  if (problems.length > 0) {
    console.log(`db:check: FAILED (${String(problems.length)} problem(s))`);
    return 1;
  }
  console.log(
    `db:check: passed (${String(files.length)} migration(s), ${String(added.length)} new)`,
  );
  return 0;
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
