/**
 * The shards of the root self-tests and of `test:db` are exactly the unsharded sets. The real sets
 * are read from package.json and listed by Vitest, with no database; the red cases run the real
 * script in a scratch directory where `pnpm` is a stub.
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
import { splitProblems } from '../shards.ts';
import { shardNames, SPLITS, splitOf, unsharded, vitestArguments } from '../suite-shards.ts';
import { ci, root, run } from './helpers.ts';

const SUITES = ['selftest', 'db-tests'] as const;

describe('the split of a suite', { timeout: 120_000 }, () => {
  it.each(SUITES)('%s: the shards are the unsharded set, each item once', (suite) => {
    const all = unsharded(suite);
    const shards = splitOf(suite, all);
    expect(splitProblems(shards, all, suite)).toEqual([]);
    expect(Object.keys(shards)).toEqual(shardNames(suite));
    expect(Object.values(shards).flat().sort()).toEqual([...all].sort());
  });

  it('takes the self-tests from the files on disk, database tests aside', () => {
    const onDisk = globSync('scripts/**/*.test.ts', { cwd: root });
    expect(unsharded('selftest')).toEqual(
      onDisk.filter((file) => !file.endsWith('.db.test.ts')).sort(),
    );
  });

  it.each(SUITES)('%s: a new item is in the last shard without being listed', (suite) => {
    const all = [...unsharded(suite), 'new-item'];
    expect(splitOf(suite, all)[SPLITS[suite].rest]).toContain('new-item');
    expect(splitProblems(splitOf(suite, all), all, suite)).toEqual([]);
  });

  it.each(SUITES)('%s: a named item that is gone, or listed twice, is refused', (suite) => {
    const [first = ''] = Object.values(SPLITS[suite].named).flat();
    const without = unsharded(suite).filter((item) => item !== first);
    expect(splitProblems(splitOf(suite, without), without, suite)).toEqual([
      `not a file of ${suite}: ${first}`,
    ]);
    const twice = [...unsharded(suite), ...unsharded(suite)];
    expect(splitProblems(splitOf(suite, twice), twice, suite).join()).toContain('listed twice');
  });

  it('refuses a command of the database chain that two shards take', () => {
    const all = unsharded('db-tests');
    const shards = splitOf('db-tests', all);
    const [command = ''] = shards['scripts'] ?? [];
    const overlapping = { ...shards, poc: [...(shards['poc'] ?? []), command] };
    expect(splitProblems(overlapping, all, 'test:db')).toEqual([`listed twice: ${command}`]);
  });

  it('gives each command of the database chain that is no package a shard of its own', () => {
    const shards = splitOf('db-tests', unsharded('db-tests'));
    expect(shards['scripts']).toEqual([expect.stringContaining('vitest run --dir scripts ')]);
    expect(shards['poc']).toEqual([expect.stringContaining('vitest run --dir poc ')]);
    expect(shards['other-suites']).toEqual(
      shards['other-suites']?.filter((command) => command.startsWith('pnpm --filter ')),
    );
  });

  it('refuses an empty last shard', () => {
    const named = Object.values(SPLITS.selftest.named).flat();
    expect(splitProblems(splitOf('selftest', named), named, 'test:root')).toEqual([
      'empty shard: gates',
    ]);
  });

  it('reads only a `vitest run` script', () => {
    expect(vitestArguments("vitest run --exclude '**/x'")).toEqual(['--exclude', '**/x']);
    expect(() => vitestArguments('vitest --dir scripts')).toThrow('not a "vitest run" script');
  });
});

describe('suite-shards.ts', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'suite-shards-'));
  mkdirSync(join(scratch, 'scripts/ci'), { recursive: true });
  mkdirSync(join(scratch, 'bin'));
  for (const file of ['suite-shards.ts', 'shards.ts', 'output.ts', 'gate-contract.ts']) {
    cpSync(join(ci, file), join(scratch, 'scripts/ci', file));
  }
  writeFileSync(
    join(scratch, 'bin/pnpm'),
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[2] === 'list') {
  const filters = args.filter((arg) => arg.startsWith(process.cwd()));
  const files = JSON.parse(process.env.LIST).map((file) => process.cwd() + '/' + file);
  const some = files.filter((file) => filters.length === 0 || filters.includes(file));
  console.log(JSON.stringify(some.map((file) => ({ file }))));
  process.exit(Number(process.env.LIST_EXIT ?? 0));
}
const inherited = [process.env.DB_SHARD, process.env.SELFTEST_SHARD].filter(Boolean);
fs.appendFileSync('calls', JSON.stringify({ args, inherited }) + '\\n');
process.exit(Number(process.env.RUN_EXIT ?? 0));
`,
  );
  chmodSync(join(scratch, 'bin/pnpm'), 0o755);
  mkdirSync(join(scratch, '.github/workflows'), { recursive: true });
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const writeWorkflow = (text: string) => {
    writeFileSync(join(scratch, '.github/workflows/ci.yml'), text);
  };
  writeWorkflow(workflow);
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  const named = Object.values(SPLITS.selftest.named).flat();
  const files = [...named, 'scripts/new.test.ts'];
  const takenCommands = Object.values(SPLITS['db-tests'].named).flat();
  const chain = [...takenCommands, 'pnpm --filter @aibos/new test:db'].join(' && ');

  function shard(args: string[], env: Record<string, string> = {}, testDb = chain) {
    writeFileSync(
      join(scratch, 'package.json'),
      JSON.stringify({
        type: 'module',
        scripts: { 'test:root': 'vitest run --dir scripts', 'test:db': testDb },
      }),
    );
    writeFileSync(join(scratch, 'calls'), '');
    const result = run(process.execPath, [join(scratch, 'scripts/ci/suite-shards.ts'), ...args], {
      cwd: scratch,
      env: {
        LIST: JSON.stringify(files),
        PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
        DB_SHARD: 'stale',
        SELFTEST_SHARD: 'stale',
        ...env,
      },
    });
    const calls = readFileSync(join(scratch, 'calls'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { args: string[]; inherited: string[] });
    return { ...result, calls };
  }
  const relativeTo = (args: string[]) => args.map((arg) => arg.slice(arg.indexOf('scripts/')));

  it('runs the root script on the files of the shard, the new one among the rest', () => {
    const scans = shard(['selftest', 'scans']);
    expect(scans.stderr).toBe('');
    expect(scans.status).toBe(0);
    expect(scans.calls).toHaveLength(1);
    expect(scans.calls[0]?.args.slice(0, 2)).toEqual(['run', 'test:root']);
    expect(relativeTo(scans.calls[0]?.args.slice(2) ?? [])).toEqual(named);
    const gates = shard(['selftest', 'gates']);
    expect(relativeTo(gates.calls[0]?.args.slice(2) ?? [])).toEqual(['scripts/new.test.ts']);
    expect(gates.calls[0]?.inherited).toEqual([]);
  });

  it('runs the commands of the chain that the shard takes', () => {
    const other = shard(['db-tests', 'other-suites']);
    expect(other.status).toBe(0);
    expect(other.calls).toEqual([
      { args: ['exec', 'sh', '-c', 'pnpm --filter @aibos/new test:db'], inherited: [] },
    ]);
    for (const name of ['scripts', 'poc'] as const) {
      expect(shard(['db-tests', name]).calls).toEqual([
        { args: ['exec', 'sh', '-c', SPLITS['db-tests'].named[name].join()], inherited: [] },
      ]);
    }
  });

  const step = 'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"';
  it.each<[string, string | RegExp, string]>([
    ['a matrix of scans alone', 'shard: [scans, gates]', 'shard: [scans]'],
    ['a matrix of gates alone', 'shard: [scans, gates]', 'shard: [gates]'],
    ['another command in the step', step, "run: 'true'"],
    ['no ci-selftest job', / {2}ci-selftest:\n[\s\S]*?"\$SELFTEST_SHARD"\n/, ''],
  ])('makes every self-test shard red for %s', (_, from, to) => {
    const changed = workflow.replace(from, to);
    expect(changed).not.toBe(workflow);
    writeWorkflow(changed);
    try {
      for (const name of shardNames('selftest')) {
        const result = shard(['selftest', name]);
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('ci-selftest');
        expect(result.calls).toEqual([]);
      }
    } finally {
      writeWorkflow(workflow);
    }
  });

  it.each(SUITES)('%s: keeps the exit code of the tests', (suite) => {
    expect(shard([suite, shardNames(suite)[0] ?? ''], { RUN_EXIT: '1' }).status).toBe(1);
  });

  it.each<[string, string[], Record<string, string>, string?]>([
    ['no suite', [], {}],
    ['an unknown suite', ['toString', 'gates'], {}],
    ['no shard', ['selftest'], {}],
    ['an empty shard value', ['selftest', ''], {}],
    ['a shard of another suite', ['selftest', 'db-package'], {}],
    ['a malformed shard', ['db-tests', '1/2'], {}],
    ['two shards', ['selftest', 'scans', 'gates'], {}],
    ['a named file that is gone', ['selftest', 'gates'], { LIST: JSON.stringify(files.slice(1)) }],
    ['a shard left empty', ['selftest', 'gates'], { LIST: JSON.stringify(named) }],
    ['a list that fails', ['selftest', 'scans'], { LIST_EXIT: '1' }],
    ['a chain with nothing else', ['db-tests', 'db-package'], {}, takenCommands.join(' && ')],
    ['a chain without the named command', ['db-tests', 'other-suites'], {}, 'vitest run --dir poc'],
    [
      'a chain where a named command changed',
      ['db-tests', 'other-suites'],
      {},
      chain.replace('--dir scripts', '--dir scripts --bail=1'),
    ],
  ])('runs nothing and is red for %s', (_, args, env, testDb) => {
    const result = shard(args, env, testDb);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('suite-shards:');
    expect(result.calls).toEqual([]);
  });
});
