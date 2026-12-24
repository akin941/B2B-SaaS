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
import {
  collected,
  LEAK_CONFIG,
  LEAK_FILES,
  LEAK_SHARDS,
  MUTATION_SHARDS,
  shardProblems,
} from '../leak-shards.ts';
import { ci, root, run } from './helpers.ts';

const listed = Object.values(LEAK_FILES).flat().sort();

describe('the shards of the leak gate', { timeout: 120_000 }, () => {
  it('are together the files the unsharded command runs, each once', () => {
    const all = collected();
    expect(shardProblems(LEAK_FILES, all)).toEqual([]);
    expect(listed).toEqual(all);
    // Nor is there a test file beside them that the configuration stopped collecting.
    const onDisk = globSync('packages/testing/test/leak-gate/**/*.test.ts', { cwd: root });
    expect(onDisk.sort()).toEqual(all);
  });

  it.each(Object.entries(LEAK_FILES))('%s makes Vitest run exactly its files', (_, files) => {
    expect(collected(files)).toEqual([...files].sort());
  });

  it('runs every file in a shard, and every part 1..n of the mutation cases once', () => {
    const shards = Object.values(LEAK_SHARDS);
    expect([...new Set(shards.flatMap((shard) => shard.files))].sort()).toEqual(listed);
    const parts = shards.filter((shard) => shard.cases !== undefined);
    expect(parts.map((shard) => shard.cases)).toEqual(
      Array.from(
        { length: MUTATION_SHARDS },
        (_, i) => `${String(i + 1)}/${String(MUTATION_SHARDS)}`,
      ),
    );
    // Only the mutation file is split by case, and no other shard runs it.
    for (const shard of shards) {
      expect(shard.files).toEqual(
        shard.cases === undefined ? LEAK_FILES.rest : LEAK_FILES.mutation,
      );
    }
  });

  it('narrows the very command the gate runs, which clears the shard variable', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['test:leak']).toBe(
      `env -u LEAK_MUTATION_SHARD vitest run --config ${LEAK_CONFIG}`,
    );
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
  for (const file of ['leak-shards.ts', 'shards.ts', 'output.ts']) {
    cpSync(join(ci, file), join(scratch, 'scripts/ci', file));
  }
  writeFileSync(join(scratch, 'package.json'), '{ "type": "module" }');
  writeFileSync(
    join(scratch, 'bin/pnpm'),
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[2] === 'list') {
  const filters = args.slice(args.indexOf('--config') + 2);
  const files = JSON.parse(process.env.LIST).map((file) => process.cwd() + '/' + file);
  const some = files.filter((file) => filters.length === 0 || filters.includes(file));
  console.log(JSON.stringify(some.map((file) => ({ file }))));
  process.exit(Number(process.env.LIST_EXIT ?? 0));
}
const cases = process.env.LEAK_MUTATION_SHARD ?? 'all';
fs.appendFileSync('calls', args.join(' ') + ' cases=' + cases + '\\n');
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

  it.each(Object.entries(LEAK_SHARDS))('runs Vitest on the files of %s', (name, shard_) => {
    // Whatever the surroundings say, the shard decides which cases run.
    const result = shard([name], { LEAK_MUTATION_SHARD: '9/9' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const words = result.calls.trim().split(' ');
    const command = ['exec', 'vitest', 'run', '--config', LEAK_CONFIG];
    expect(words.slice(0, 5)).toEqual(command);
    expect(words.pop()).toBe(`cases=${shard_.cases ?? 'all'}`);
    expect(words.slice(5).map((path) => path.slice(path.indexOf('packages/')))).toEqual(
      shard_.files,
    );
    // A run without mutation cases says so last; a shard of them is marked by the reporter.
    expect(result.stdout.includes(`PARTIAL: shard ${name} `)).toBe(shard_.cases === undefined);
  });

  it('keeps the exit code of the tests', () => {
    expect(shard(['mutation-1'], { RUN_EXIT: '1' }).status).toBe(1);
  });

  it.each<[string, string[], Record<string, string>]>([
    ['no shard', [], {}],
    ['an unknown shard', ['mutation-5'], {}],
    ['a name of an object', ['toString'], {}],
    ['two shards', ['mutation-1', 'mutation-2'], {}],
    ['a file in no shard', ['mutation-1'], { LIST: JSON.stringify([...listed, 'packages/n.ts']) }],
    ['a file that is gone', ['mutation-1'], { LIST: JSON.stringify(listed.slice(1)) }],
    ['a list that fails', ['mutation-1'], { LIST_EXIT: '1' }],
  ])('runs nothing and is red for %s', (_, args, env) => {
    const result = shard(args, env);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('leak-shards:');
    expect(result.calls).toBe('');
  });
});
