/**
 * `pnpm test:leak` split by test file, one CI job per shard (docs/process/CI_GATES.md). Usage:
 * leak-shards.ts <shard>. Every file is named: no pattern that could quietly match nothing.
 *
 * Before anything runs, the shards together must be exactly the files the unsharded command
 * collects, and Vitest must collect exactly the files of the shard: a file that was added, renamed
 * or listed twice turns every shard red instead of running nowhere.
 * Exit: the exit code of `pnpm test:leak`; 2 when the shards cannot be trusted.
 */
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const DIRECTORY = 'packages/testing/test/leak-gate';
export const LEAK_CONFIG = 'packages/testing/vitest.leak.config.ts';

const inDirectory = (files: string[]) => files.map((file) => `${DIRECTORY}/${file}`);

/** The keys are the matrix of the `db-leak` job in all three workflows. */
export const LEAK_SHARDS: Readonly<Record<string, readonly string[]>> = {
  // By far the slowest file: every case builds a database of its own, for every table.
  mutation: inDirectory(['mutation.db.test.ts']),
  'catalog-and-behaviour': inDirectory([
    'behaviour-suite.db.test.ts',
    'behaviour.db.test.ts',
    'discovery.test.ts',
    'gate.db.test.ts',
    'plans.db.test.ts',
    'pooler.db.test.ts',
    'schema.db.test.ts',
  ]),
};

/** What is wrong with `shards` as a split of `all`, the files of the unsharded command. */
export function shardProblems(
  shards: Readonly<Record<string, readonly string[]>>,
  all: readonly string[],
): string[] {
  const found: string[] = [];
  if (all.length === 0) found.push('the unsharded command collects no file');
  const listed = Object.values(shards).flat();
  for (const [name, files] of Object.entries(shards)) {
    if (files.length === 0) found.push(`empty shard: ${name}`);
  }
  for (const file of all) {
    if (!listed.includes(file)) found.push(`in no shard: ${file}`);
  }
  for (const [index, file] of listed.entries()) {
    if (!all.includes(file)) found.push(`not a file of the leak gate: ${file}`);
    if (listed.indexOf(file) !== index) found.push(`listed twice: ${file}`);
  }
  return found;
}

/** The files Vitest would run for these arguments of the command; all of them without any. */
export function collected(files: readonly string[] = []): string[] {
  const filters = files.map((file) => join(root, file));
  const { status, stdout, stderr } = spawnSync(
    'pnpm',
    ['exec', 'vitest', 'list', '--filesOnly', '--json', '--config', LEAK_CONFIG, ...filters],
    { cwd: root, encoding: 'utf8' },
  );
  if (status !== 0) throw new Error(`vitest list failed (exit ${String(status)}): ${stderr}`);
  const list = JSON.parse(stdout) as { file: string }[];
  return list.map(({ file }) => relative(root, file)).sort();
}

function main(): void {
  const [name = '', ...rest] = process.argv.slice(2);
  const files = Object.hasOwn(LEAK_SHARDS, name) ? LEAK_SHARDS[name] : undefined;
  if (files === undefined || rest.length > 0) {
    throw new Error(`usage: leak-shards.ts <${Object.keys(LEAK_SHARDS).join('|')}>`);
  }
  const problems = shardProblems(LEAK_SHARDS, collected());
  if (problems.length > 0) throw new Error(problems.join('\n  '));
  const selected = collected(files);
  if (selected.join() !== [...files].sort().join()) {
    throw new Error(`the shard would run other files than it lists: ${selected.join(', ')}`);
  }
  console.log(`leak-shards: ${name}: ${selected.join(', ')}`);
  // The command of package.json, narrowed: the shards cannot drift from it.
  const filters = files.map((file) => join(root, file));
  const run = spawnSync('pnpm', ['run', 'test:leak', ...filters], { cwd: root, stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`leak-shards: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
