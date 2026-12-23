/**
 * `pnpm test:leak` split into one CI job per shard (docs/process/CI_GATES.md): by test file, and
 * the mutation file once more by case. Usage: leak-shards.ts <shard>. Every file is named: no
 * pattern that could quietly match nothing.
 *
 * Before anything runs, the file lists together must be exactly the files the unsharded command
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

/** The split by file: together, each once, the files of the unsharded command. */
export const LEAK_FILES = {
  // By far the slowest file: every case builds a database of its own, for every table. It is
  // split once more, by case.
  mutation: inDirectory(['mutation.db.test.ts']),
  rest: inDirectory([
    'behaviour-suite.db.test.ts',
    'behaviour.db.test.ts',
    'discovery.test.ts',
    'gate.db.test.ts',
    'plans.db.test.ts',
    'pooler.db.test.ts',
    'schema.db.test.ts',
    'shard.test.ts',
  ]),
};

/** Into how many parts the mutation cases are dealt (packages/testing/test/leak-gate/shard.ts). */
export const MUTATION_SHARDS = 4;

export interface LeakShard {
  files: readonly string[];
  /** `LEAK_MUTATION_SHARD` for this shard; without it the files run whole. */
  cases?: string;
}

/** The keys are the matrix of the `db-leak` job in all three workflows. */
export const LEAK_SHARDS: Readonly<Record<string, LeakShard>> = {
  ...Object.fromEntries(
    Array.from({ length: MUTATION_SHARDS }, (_, i) => [
      `mutation-${String(i + 1)}`,
      { files: LEAK_FILES.mutation, cases: `${String(i + 1)}/${String(MUTATION_SHARDS)}` },
    ]),
  ),
  'catalog-and-behaviour': { files: LEAK_FILES.rest },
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
  const shard = Object.hasOwn(LEAK_SHARDS, name) ? LEAK_SHARDS[name] : undefined;
  if (shard === undefined || rest.length > 0) {
    throw new Error(`usage: leak-shards.ts <${Object.keys(LEAK_SHARDS).join('|')}>`);
  }
  const { files, cases } = shard;
  const problems = shardProblems(LEAK_FILES, collected());
  if (problems.length > 0) throw new Error(problems.join('\n  '));
  const selected = collected(files);
  if (selected.join() !== [...files].sort().join()) {
    throw new Error(`the shard would run other files than it lists: ${selected.join(', ')}`);
  }
  console.log(`leak-shards: ${name}: ${selected.join(', ')} (cases: ${cases ?? 'all'})`);
  // Vitest itself, not `pnpm test:leak`, which clears the variable: that script is for the whole
  // suite. A test holds the two to the same command.
  const filters = files.map((file) => join(root, file));
  const env = { ...process.env };
  delete env['LEAK_MUTATION_SHARD'];
  if (cases !== undefined) env['LEAK_MUTATION_SHARD'] = cases;
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run', '--config', LEAK_CONFIG, ...filters], {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  // A shard of the mutation cases is marked by partial-reporter.ts; this one has no reporter line.
  if (cases === undefined) console.log(`PARTIAL: shard ${name} runs no mutation case`);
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
