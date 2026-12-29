/**
 * Says which packages a change would have tested. SHADOW ONLY: nothing is skipped on its advice.
 * Usage: select-targets.ts --base <ref> --head <ref> [--label <name>]... [--out <file>]
 *        select-targets.ts --ci [--out <file>]   (in the workflow: BASE_SHA, HEAD_SHA, PR_LABELS)
 * stdout: {"mode", "reasons", "changedPackages", "selectedPackages", "alwaysRun"}; the same goes
 * to the job summary. Run at the repository root.
 * Fails closed: anything that cannot be read or decided is an error (exit 2) or the full suite.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ALWAYS_RUN,
  DOCUMENTATION,
  FULL_LABEL,
  packageDirectory,
  PATH_RULES,
  WORKSPACE_GLOBS,
} from './full-suite-rules.ts';
import { git, gitList, resolveRange } from './git-range.ts';

export interface Reason {
  path: string;
  rule: string;
}

export interface Selection {
  mode: 'full' | 'targeted';
  reasons: Reason[];
  changedPackages: string[];
  selectedPackages: string[];
  alwaysRun: string[];
}

type Json = Record<string, unknown>;

interface Package {
  name: string;
  dependencies: string[];
}

/** Directory -> package. */
type Workspace = Map<string, Package>;

const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const MANIFEST = /^(apps|packages|modules|poc)\/[^/]+\/package\.json$/;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The manifest at a commit; undefined when there is none. Anything else than an object throws. */
function manifest(ref: string, file: string): Json | undefined {
  if (gitList(['ls-tree', '-z', '--name-only', ref, '--', file]).length === 0) return undefined;
  let content: unknown;
  try {
    content = JSON.parse(git(['show', `${ref}:${file}`]).toString('utf8'));
  } catch (error) {
    throw new Error(`${file} at ${ref} is not valid JSON`, { cause: error });
  }
  if (!isObject(content)) throw new Error(`${file} at ${ref} is not an object`);
  return content;
}

function dependencyNames(content: Json, file: string): string[] {
  return FIELDS.flatMap((field) => {
    const block = content[field];
    if (block === undefined) return [];
    if (!isObject(block)) throw new Error(`${file}: ${field} is not an object`);
    return Object.keys(block);
  });
}

/** The packages at a commit, none included. Every manifest there must be readable. */
function packagesAt(ref: string): Workspace {
  const files = gitList(['ls-tree', '-r', '-z', '--name-only', ref]).filter((file) =>
    MANIFEST.test(file),
  );
  const found: Workspace = new Map();
  const names = new Set<string>();
  for (const file of files) {
    const content = manifest(ref, file) as Json;
    const name = content['name'];
    if (typeof name !== 'string' || name === '' || names.has(name)) {
      throw new Error(`${file} at ${ref}: the package name is missing or not unique`);
    }
    names.add(name);
    found.set(dirname(file), { name, dependencies: dependencyNames(content, file) });
  }
  return found;
}

export function workspaceAt(ref: string): Workspace {
  const found = packagesAt(ref);
  if (found.size === 0) throw new Error(`no workspace package at ${ref}`);
  return found;
}

/** Whether pnpm-workspace.yaml names exactly the directories the graph is built from. */
function knownGlobs(ref: string): boolean {
  const text = git(['show', `${ref}:pnpm-workspace.yaml`]).toString('utf8');
  const block = /^packages:[ \t]*\n((?:[ \t]+-[^\n]*\n)+)/m.exec(text)?.[1] ?? '';
  const globs = block
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^[ \t]+-[ \t]*/, '').replace(/^(['"])(.*)\1$/, '$2'));
  return JSON.stringify(globs.sort()) === JSON.stringify([...WORKSPACE_GLOBS].sort());
}

/** The paths of critical-paths.txt among these, decided by the script the guard uses. */
function criticalPaths(paths: string[]): Set<string> {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, 'classify-critical.ts')], {
    input: paths.join('\n'),
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`classify-critical failed: ${result.stderr.trim()}`);
  const { matches } = JSON.parse(result.stdout) as { matches: { path: string }[] };
  return new Set(matches.map((match) => match.path));
}

interface Changed {
  path: string;
  /** Git file modes of both sides: 120000 is a symlink, 160000 a submodule. */
  modes: string[];
}

/** Without rename detection both sides of a rename are listed; no setting may hide a submodule. */
function changedFiles(base: string, head: string): Changed[] {
  const diff = ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', '--ignore-submodules=none'];
  const fields = gitList([...diff, base, head]);
  const found: Changed[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const [from = '', to = ''] = (fields[i] ?? '').slice(1).split(' ');
    found.push({ path: fields[i + 1] ?? '', modes: [from, to] });
  }
  return found;
}

/** Added or removed package, or changed dependency blocks. */
function changesGraph(path: string, base: string, head: string): boolean {
  if (path !== 'package.json' && !MANIFEST.test(path)) return false;
  const [before, after] = [manifest(base, path), manifest(head, path)];
  if (before === undefined || after === undefined) return true;
  const blocks = (content: Json) =>
    JSON.stringify([content['name'], ...FIELDS.map((field) => content[field] ?? {})]);
  return blocks(before) !== blocks(after);
}

/** The names that depend on one of `start`, directly or indirectly, and `start` itself. */
export function withDependents(start: Set<string>, graphs: Workspace[]): Set<string> {
  const found = new Set(start);
  const packages = graphs.flatMap((graph) => [...graph.values()]);
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const { name, dependencies } of packages) {
      if (dependencies.some((dependency) => found.has(dependency))) found.add(name);
    }
  }
  return found;
}

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].sort();
const alwaysRun = (): string[] => Object.keys(ALWAYS_RUN);

export function select(baseRef: string, headRef: string, labels: string[]): Selection {
  const range = resolveRange(baseRef, headRef);
  if (range.kind !== 'range') throw new Error('nothing to compare with');
  const head = range.head;
  // What the change does since it left the base, not what the base did meanwhile.
  const base = git(['merge-base', range.base, head]).toString().trim();
  const files = changedFiles(base, head);
  const paths = files.map((file) => file.path);
  if (paths.length === 0) throw new Error('no changed file: nothing to select from');
  const unreadable = paths.find((path) => /\p{Cc}/u.test(path));
  if (unreadable !== undefined) throw new Error(`malformed path: ${JSON.stringify(unreadable)}`);

  // Only the base may be without packages: the first promotion, from before the workspace.
  const [before, after] = [packagesAt(base), workspaceAt(head)];
  const critical = criticalPaths(paths);
  const reasons: Reason[] = [];
  const changed = new Set<string>();
  for (const { path, modes } of files) {
    const directory = packageDirectory(path) ?? '';
    const owners = [before.get(directory), after.get(directory)].flatMap((p) =>
      p ? [p.name] : [],
    );
    for (const name of owners) changed.add(name);

    const rules = PATH_RULES.filter((rule) => rule.patterns.some((pattern) => pattern.test(path)));
    const ids = rules.map((rule) => rule.id);
    if (critical.has(path)) ids.push('critical-path');
    if (changesGraph(path, base, head)) ids.push('package-graph');
    // Either can point anywhere, into another package too.
    if (modes.includes('120000')) ids.push('symlink');
    if (modes.includes('160000')) ids.push('submodule');
    const documentation = DOCUMENTATION.some((pattern) => pattern.test(path));
    if (ids.length === 0 && owners.length === 0 && !documentation) ids.push('unknown');
    reasons.push(...ids.map((rule) => ({ path, rule })));
  }
  // Without a graph at the base there is nothing to narrow by.
  if (before.size === 0) reasons.push({ path: '', rule: 'base-without-packages' });
  if (!knownGlobs(head)) reasons.push({ path: 'pnpm-workspace.yaml', rule: 'package-graph' });
  if (labels.some((label) => label.toLowerCase() === FULL_LABEL)) {
    reasons.push({ path: '', rule: 'label' });
  }

  const full = reasons.length > 0;
  const everything = [...after.values()].map((p) => p.name);
  return {
    mode: full ? 'full' : 'targeted',
    reasons,
    changedPackages: sorted(changed),
    selectedPackages: sorted(full ? everything : withDependents(changed, [before, after])).filter(
      (name) => everything.includes(name),
    ),
    alwaysRun: alwaysRun(),
  };
}

/** A run that is not a pull request has no change to select from: it runs everything. */
function notAPullRequest(): Selection {
  const names = [...workspaceAt('HEAD').values()].map((p) => p.name);
  return {
    mode: 'full',
    reasons: [{ path: '', rule: 'no-pull-request' }],
    changedPackages: [],
    selectedPackages: sorted(names),
    alwaysRun: alwaysRun(),
  };
}

function labelsFrom(json: string | undefined): string[] {
  const value: unknown = JSON.parse(json ?? '');
  if (!Array.isArray(value) || value.some((label) => typeof label !== 'string')) {
    throw new Error('PR_LABELS is not a list of names');
  }
  return value as string[];
}

function main(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      label: { type: 'string', multiple: true },
      ci: { type: 'boolean' },
      out: { type: 'string' },
    },
  });
  const env = process.env;
  let selection: Selection;
  if (values.ci && env['GITHUB_EVENT_NAME'] !== 'pull_request') {
    selection = notAPullRequest();
  } else {
    const base = values.ci ? env['BASE_SHA'] : values.base;
    const head = values.ci ? env['HEAD_SHA'] : values.head;
    if (!base || !head) throw new Error('a base and a head are needed');
    const labels = values.ci ? labelsFrom(env['PR_LABELS']) : (values.label ?? []);
    selection = select(base, head, labels);
  }

  const json = JSON.stringify(selection, null, 2);
  if (values.out !== undefined) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, `${json}\n`);
  }
  const summary = env['GITHUB_STEP_SUMMARY'];
  if (summary) {
    appendFileSync(
      summary,
      `### Target selection (shadow: nothing is skipped)\n\n` +
        `Mode: **${selection.mode}**, selected packages: ${String(selection.selectedPackages.length)}\n\n` +
        `\`\`\`json\n${json}\n\`\`\`\n`,
    );
  }
  process.stdout.write(`${json}\n`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`select-targets: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
