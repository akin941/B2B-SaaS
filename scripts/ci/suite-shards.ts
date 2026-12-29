/**
 * The root self-tests and `pnpm test:db`, each split into one CI job per shard
 * (docs/process/CI_GATES.md). Usage: suite-shards.ts <selftest|db-tests> <shard>.
 *
 * The root script stays the one definition of the suite: the files Vitest collects for `test:root`,
 * the commands `test:db` chains. A split names what its heavy shards take; the last shard takes
 * everything else, so a new test file or package is in a shard without anyone listing it.
 * Before anything runs, the shards together must be exactly the unsharded set, each once, none
 * empty, and Vitest must collect exactly the files of a self-test shard. A self-test shard also
 * refuses a ci.yml whose `ci-selftest` job is not the one of gate-contract.ts: the shards that
 * remain are red when one is dropped.
 * Exit: the exit code of the tests; 2 when the shards cannot be trusted.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { selftestJobProblems } from './gate-contract.ts';
import { splitProblems, vitestFiles } from './shards.ts';

const root = resolve(import.meta.dirname, '../..');

interface Split {
  script: string;
  named: Readonly<Record<string, readonly string[]>>;
  /** The shard that takes whatever `named` does not. */
  rest: string;
}

/** The keys of the shards are the matrix of the job of the same name in the workflows. */
export const SPLITS = {
  selftest: {
    script: 'test:root',
    // The slow files but one: boundaries.test.ts alone takes as long as these together.
    named: {
      scans: [
        'scripts/ci/__tests__/dependency-policy.test.ts',
        'scripts/ci/__tests__/promotion-guard.test.ts',
        'scripts/ci/__tests__/secret-scan.test.ts',
        'scripts/ci/__tests__/test-tamper.test.ts',
      ],
    },
    rest: 'gates',
  },
  'db-tests': {
    script: 'test:db',
    // The package with the most tests, and the two commands that are not a package's.
    named: {
      'db-package': ['pnpm --filter @aibos/db test:db'],
      scripts: ['vitest run --dir scripts --testTimeout=60000 --hookTimeout=60000 .db.test.'],
      poc: ['vitest run --dir poc --testTimeout=60000 --hookTimeout=60000 .db.test.'],
    },
    rest: 'other-suites',
  },
} satisfies Record<string, Split>;

export type Suite = keyof typeof SPLITS;

export const shardNames = (suite: Suite): string[] => [
  ...Object.keys(SPLITS[suite].named),
  SPLITS[suite].rest,
];

export function splitOf(suite: Suite, all: readonly string[]): Record<string, readonly string[]> {
  const { named, rest } = SPLITS[suite];
  const taken = Object.values<readonly string[]>(named).flat();
  return { ...named, [rest]: all.filter((item) => !taken.includes(item)) };
}

/** The arguments of a `vitest run …` script; any other script cannot be narrowed to files. */
export function vitestArguments(script: string): string[] {
  const [command, run, ...args] = script.split(/\s+/).map((word) => word.replace(/^'(.*)'$/, '$1'));
  if (command !== 'vitest' || run !== 'run')
    throw new Error(`not a "vitest run" script: ${script}`);
  return args;
}

function rootScript(name: string): string {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const script = scripts?.[name];
  if (!script) throw new Error(`package.json has no ${name} script`);
  return script;
}

/** The unsharded set: test files, or the commands of the database chain. */
export function unsharded(suite: Suite): string[] {
  const script = rootScript(SPLITS[suite].script);
  return suite === 'selftest' ? vitestFiles(root, vitestArguments(script)) : script.split(' && ');
}

function main(): void {
  const [suite = '', name = '', ...more] = process.argv.slice(2);
  if (!Object.hasOwn(SPLITS, suite)) {
    throw new Error(`usage: suite-shards.ts <${Object.keys(SPLITS).join('|')}> <shard>`);
  }
  const known = suite as Suite;
  if (!shardNames(known).includes(name) || more.length > 0) {
    throw new Error(`usage: suite-shards.ts ${suite} <${shardNames(known).join('|')}>`);
  }
  if (known === 'selftest') {
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const differs = selftestJobProblems(workflow, shardNames(known));
    if (differs.length > 0) throw new Error(differs.join('\n  '));
  }
  const { script } = SPLITS[known];
  const all = unsharded(known);
  const shards = splitOf(known, all);
  const problems = splitProblems(shards, all, script);
  if (problems.length > 0) throw new Error(problems.join('\n  '));
  const items = shards[name] ?? [];

  // The shard is decided; nothing the tests start may read it again.
  const env = { ...process.env };
  delete env['DB_SHARD'];
  delete env['SELFTEST_SHARD'];
  console.log(`suite-shards: ${suite} ${name}:\n  ${items.join('\n  ')}`);
  let args: string[];
  if (known === 'selftest') {
    const filters = items.map((file) => join(root, file));
    const selected = vitestFiles(root, [...vitestArguments(rootScript(script)), ...filters]);
    if (selected.join() !== [...items].sort().join()) {
      throw new Error(`the shard would run other files than it lists: ${selected.join(', ')}`);
    }
    args = ['run', script, ...filters];
  } else {
    // As in the chain: in order, and nothing after the first failure.
    args = ['exec', 'sh', '-c', items.join(' && ')];
  }
  const run = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', env });
  process.exitCode = run.status ?? 1;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`suite-shards: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
