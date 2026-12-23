/**
 * What every split of a test suite into CI jobs needs (leak-shards.ts, suite-shards.ts): the proof
 * that the shards together are the unsharded set, and Vitest's own word on which files it runs.
 */
import { spawnSync } from 'node:child_process';
import { relative } from 'node:path';

/** What is wrong with `shards` as a split of `all`; `scope` names what `all` is the whole of. */
export function splitProblems(
  shards: Readonly<Record<string, readonly string[]>>,
  all: readonly string[],
  scope: string,
): string[] {
  const found: string[] = [];
  if (all.length === 0) found.push('the unsharded command collects no file');
  const listed = Object.values(shards).flat();
  for (const [name, items] of Object.entries(shards)) {
    if (items.length === 0) found.push(`empty shard: ${name}`);
  }
  for (const item of all) {
    if (!listed.includes(item)) found.push(`in no shard: ${item}`);
  }
  for (const [index, item] of listed.entries()) {
    if (!all.includes(item)) found.push(`not a file of ${scope}: ${item}`);
    if (listed.indexOf(item) !== index) found.push(`listed twice: ${item}`);
  }
  return found;
}

/** The files, relative to `root`, that `vitest list` collects with these arguments. */
export function vitestFiles(root: string, args: readonly string[]): string[] {
  const { status, stdout, stderr } = spawnSync(
    'pnpm',
    ['exec', 'vitest', 'list', '--filesOnly', '--json', ...args],
    { cwd: root, encoding: 'utf8' },
  );
  if (status !== 0) throw new Error(`vitest list failed (exit ${String(status)}): ${stderr}`);
  const list = JSON.parse(stdout) as { file: string }[];
  return list.map(({ file }) => relative(root, file)).sort();
}
