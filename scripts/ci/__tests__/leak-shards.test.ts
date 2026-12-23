/**
 * The shards of the leak gate are exactly the files of `pnpm test:leak`. The real files are listed
 * by Vitest itself, with no database; the red cases break the list, or stand in for pnpm.
 */
import {
  chmodSync,
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { collected, LEAK_CONFIG, LEAK_SHARDS, shardProblems } from '../leak-shards.ts';
import { ci, root, run } from './helpers.ts';

const listed = Object.values(LEAK_SHARDS).flat().sort();

describe('the shards of the leak gate', { timeout: 120_000 }, () => {
  it('are together the files the unsharded command runs, each once', () => {
    const all = collected();
    expect(shardProblems(LEAK_SHARDS, all)).toEqual([]);
    expect(listed).toEqual(all);
    // Nor is there a test file beside them that the configuration stopped collecting.
    const onDisk = globSync('packages/testing/test/leak-gate/**/*.test.ts', { cwd: root });
    expect(onDisk.sort()).toEqual(all);
  });

  it.each(Object.entries(LEAK_SHARDS))('%s makes Vitest run exactly its files', (_, files) => {
    expect(collected(files)).toEqual([...files].sort());
  });

  it('narrows the very command the gate runs', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['test:leak']).toBe(`vitest run --config ${LEAK_CONFIG}`);
  });

  const all = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
  const good = { one: ['a.test.ts'], two: ['b.test.ts', 'c.test.ts'] };

  it('accepts a split that is complete', () => {
    expect(shardProblems(good, all)).toEqual([]);
  });

  it.each<[string, Record<string, string[]>, string[], string]>([
    ['a file in no shard', { ...good, two: ['b.test.ts'] }, all, 'in no shard: c.test.ts'],
    ['a new file', good, [...all, 'd.test.ts'], 'in no shard: d.test.ts'],
    ['a removed shard', { one: good.one }, all, 'in no shard: b.test.ts'],
    ['a file in two shards', { ...good, one: ['a.test.ts', 'b.test.ts'] }, all, 'listed twice'],
    ['a file twice in one', { ...good, one: ['a.test.ts', 'a.test.ts'] }, all, 'listed twice'],
    ['a file that is gone', good, ['a.test.ts', 'b.test.ts'], 'not a file of the leak gate'],
    ['an empty shard', { ...good, three: [] }, all, 'empty shard: three'],
    ['nothing collected', {}, [], 'collects no file'],
  ])('rejects %s', (_, shards, files, message) => {
    expect(shardProblems(shards, files).join('\n')).toContain(message);
  });
});

/** The real script, where `pnpm` is a stub that lists what LIST says and records the run. */
describe('leak-shards.ts', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'shards-'));
  mkdirSync(join(scratch, 'scripts/ci'), { recursive: true });
  mkdirSync(join(scratch, 'bin'));
  cpSync(join(ci, 'leak-shards.ts'), join(scratch, 'scripts/ci/leak-shards.ts'));
  writeFileSync(join(scratch, 'package.json'), '{ "type": "module" }');
  writeFileSync(
    join(scratch, 'bin/pnpm'),
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'exec') {
  const filters = args.slice(args.indexOf('--config') + 2);
  const files = JSON.parse(process.env.LIST).map((file) => process.cwd() + '/' + file);
  const some = files.filter((file) => filters.length === 0 || filters.includes(file));
  console.log(JSON.stringify(some.map((file) => ({ file }))));
  process.exit(Number(process.env.LIST_EXIT ?? 0));
}
fs.appendFileSync('calls', args.join(' ') + '\\n');
process.exit(Number(process.env.RUN_EXIT ?? 0));
`,
  );
  chmodSync(join(scratch, 'bin/pnpm'), 0o755);
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  function shard(args: string[], env: Record<string, string> = {}) {
    writeFileSync(join(scratch, 'calls'), '');
    const result = run(process.execPath, [join(scratch, 'scripts/ci/leak-shards.ts'), ...args], {
      cwd: scratch,
      env: {
        LIST: JSON.stringify(listed),
        PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
        ...env,
      },
    });
    return { ...result, calls: readFileSync(join(scratch, 'calls'), 'utf8') };
  }

  it.each(Object.entries(LEAK_SHARDS))('runs test:leak on the files of %s', (name, files) => {
    const result = shard([name]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const paths = result.calls.trim().split(' ');
    expect(paths.slice(0, 2)).toEqual(['run', 'test:leak']);
    expect(paths.slice(2).map((path) => path.slice(path.indexOf('packages/')))).toEqual(files);
  });

  it('keeps the exit code of the tests', () => {
    expect(shard(['mutation'], { RUN_EXIT: '1' }).status).toBe(1);
  });

  it.each<[string, string[], Record<string, string>]>([
    ['no shard', [], {}],
    ['an unknown shard', ['mutations'], {}],
    ['a name of an object', ['toString'], {}],
    ['two shards', ['mutation', 'mutation'], {}],
    ['a file in no shard', ['mutation'], { LIST: JSON.stringify([...listed, 'packages/n.ts']) }],
    ['a file that is gone', ['mutation'], { LIST: JSON.stringify(listed.slice(1)) }],
    ['a list that fails', ['mutation'], { LIST_EXIT: '1' }],
  ])('runs nothing and is red for %s', (_, args, env) => {
    const result = shard(args, env);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('leak-shards:');
    expect(result.calls).toBe('');
  });
});
