/**
 * Every test file of the repository is run by exactly one job of a workflow run. The commands are
 * read from the workflow files and the package.json scripts, and Vitest itself says which files each
 * collects; no database. The nightly `stability` job repeats every suite on purpose, so there it
 * runs every file and the rule holds for the jobs beside it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { collected, LEAK_SHARDS } from '../leak-shards.ts';
import { vitestFiles } from '../shards.ts';
import { splitOf, type Suite, unsharded, vitestArguments } from '../suite-shards.ts';
import { root } from './helpers.ts';

type Scripts = Record<string, string>;

const scriptsOf = (directory: string): { name: string; scripts: Scripts } =>
  JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8')) as {
    name: string;
    scripts: Scripts;
  };
const rootScripts = scriptsOf('.').scripts;
const packages = globSync('{apps,packages,modules,poc}/*/package.json', { cwd: root }).map(
  (file) => ({ directory: dirname(file), ...scriptsOf(dirname(file)) }),
);

const listings = new Map<string, string[]>();
/** The files a command of a package.json script would run, started in `directory`. */
function listing(command: string, directory = '.'): string[] {
  const key = `${directory}: ${command}`;
  let files = listings.get(key);
  if (files === undefined) {
    const filtered = /^pnpm --filter (\S+) (\S+)$/.exec(command);
    const turbo = /^turbo run (\S+)( \/\/#test:root)?$/.exec(command);
    if (filtered) {
      const found = packages.find((candidate) => candidate.name === filtered[1]);
      if (!found) throw new Error(`no package of the name in: ${command}`);
      files = listing(found.scripts[filtered[2] ?? ''] ?? '', found.directory);
    } else if (turbo) {
      const task = turbo[1] ?? '';
      files = packages.flatMap(({ directory: of, scripts }) => {
        const script = scripts[task];
        return script === undefined ? [] : listing(script, of);
      });
      if (turbo[2]) files = [...files, ...listing(rootScripts['test:root'] ?? '')];
    } else {
      const cwd = join(root, directory);
      files = vitestFiles(cwd, vitestArguments(command)).map((file) =>
        relative(root, join(cwd, file)),
      );
    }
    listings.set(key, files);
  }
  return files;
}

interface Job {
  strategy?: { matrix?: { shard?: string[] } };
  steps?: { run?: string }[];
}

function suiteShard(suite: Suite, shard: string): readonly string[] {
  const items = splitOf(suite, unsharded(suite))[shard];
  if (!items) throw new Error(`unknown shard of ${suite}: ${shard}`);
  return items;
}

/** The files of the browser suite, as Playwright itself lists them; no browser is started. */
let browserListing: string[] | undefined;
function browserFiles(): string[] {
  if (browserListing) return browserListing;
  const app = join(root, 'apps/web');
  const listed = JSON.parse(
    execFileSync('node_modules/.bin/playwright', ['test', '--list', '--reporter=json'], {
      cwd: app,
      encoding: 'utf8',
    }),
  ) as { config: { rootDir: string }; suites: { file: string }[] };
  browserListing = listed.suites.map(({ file }) =>
    relative(root, join(listed.config.rootDir, file)),
  );
  return browserListing;
}

/** Everything `pnpm test:db` and `pnpm test:leak` run. */
const databaseFiles = (): string[] => [
  ...unsharded('db-tests').flatMap((part) => listing(part)),
  ...collected(),
];

/** The files a step runs for one shard of its job; none for a command known to run no test. */
function filesOf(run: string, shard: string): string[] {
  switch (run) {
    case 'bash scripts/ci/gate.sh test':
      return listing(rootScripts['test'] ?? '');
    case 'bash scripts/ci/gate.sh test-packages':
      return listing(rootScripts['test:packages'] ?? '');
    case 'pnpm run test:root':
      return listing(rootScripts['test:root'] ?? '');
    case 'node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"':
      return [...suiteShard('selftest', shard)];
    case 'bash scripts/ci/db-integration.sh db-tests':
      return suiteShard('db-tests', shard).flatMap((part) => listing(part));
    case 'bash scripts/ci/db-integration.sh db-leak': {
      const found = LEAK_SHARDS[shard];
      if (!found) throw new Error(`unknown shard of the leak gate: ${shard}`);
      // The mutation shards share a file and split its cases (leak-mutation-shards.test.ts).
      return found.cases === undefined || found.cases.startsWith('1/') ? [...found.files] : [];
    }
    // run-tests.ts runs what `pnpm test` runs (later-tiers.test.ts).
    case 'node scripts/ci/run-tests.ts --out dist/test-reports':
      return listing(rootScripts['test'] ?? '');
    // `pnpm test:browser` is scripts/dev/browser-tests.ts, which runs the whole Playwright suite.
    case 'bash scripts/ci/db-integration.sh --no-gate test:browser':
      return browserFiles();
    case 'bash scripts/ci/db-integration.sh --no-gate test:unstable test:browser':
      return [...listing(rootScripts['test'] ?? ''), ...databaseFiles(), ...browserFiles()];
  }
  const harmless =
    /^bash scripts\/ci\/gate\.sh (typecheck|lint|format|boundaries|test-tamper|secret-scan|dependency-policy|sbom| )+$/.test(
      run,
    ) || run === 'bash scripts/ci/db-integration.sh db-check';
  if (
    !harmless &&
    /vitest|playwright|turbo run test|p?npm( run)? test|gate\.sh|-shards|db-integration|run-tests/.test(
      run,
    )
  ) {
    throw new Error(`a command that may run tests is not accounted for: ${run}`);
  }
  return [];
}

const testFiles = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8' },
)
  .split('\0')
  .filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file)));

const WORKFLOWS = ['ci', 'post-merge', 'nightly'] as const;
type Workflow = (typeof WORKFLOWS)[number];
const text = (workflow: Workflow): string =>
  readFileSync(join(root, `.github/workflows/${workflow}.yml`), 'utf8');

/** Job -> the files it runs, over all its shards. */
function distribution(yaml: string): Map<string, string[]> {
  const { jobs } = parse(yaml) as { jobs: Record<string, Job> };
  return new Map(
    Object.entries(jobs).map(([id, job]) => {
      const shards = job.strategy?.matrix?.shard ?? [''];
      const files = shards.flatMap((shard) =>
        (job.steps ?? []).flatMap((step) => (step.run ? filesOf(step.run, shard) : [])),
      );
      return [id, files];
    }),
  );
}

/** The files no job runs, or more than one run does. */
function problems(workflow: Workflow, yaml: string, files = testFiles): string[] {
  const jobs = distribution(yaml);
  const repeats = workflow === 'nightly' ? 'stability' : '';
  const found: string[] = [];
  for (const file of files) {
    const runs = [...jobs].flatMap(([id, ran]) =>
      ran.filter((candidate) => candidate === file).map(() => id),
    );
    if (runs.length === 0) found.push(`no job runs ${file}`);
    const counted = runs.filter((id) => id !== repeats);
    if (counted.length > 1) found.push(`run more than once: ${file} (${counted.join(', ')})`);
    if (repeats && !runs.includes(repeats)) found.push(`${repeats} does not repeat ${file}`);
  }
  return found;
}

/** The workflow with one piece of text replaced; fails if the text is not there. */
function broken(workflow: Workflow, from: string | RegExp, to: string): string {
  const changed = text(workflow).replace(from, to);
  expect(changed, String(from)).not.toBe(text(workflow));
  return changed;
}

describe('the distribution of the test files over the jobs', { timeout: 600_000 }, () => {
  it.each(WORKFLOWS)('%s runs every test file in exactly one job', (workflow) => {
    expect(testFiles.length).toBeGreaterThan(100);
    expect(problems(workflow, text(workflow))).toEqual([]);
  });

  it('keeps `pnpm test` the package tests and the root self-tests', () => {
    expect(rootScripts['test']).toBe(`${rootScripts['test:packages'] ?? ''} //#test:root`);
  });

  // What the job `browser` runs is read from the script of this name: it has to be this one.
  it('keeps `pnpm test:browser` the runner of the browser suite', () => {
    expect(rootScripts['test:browser']).toBe('node scripts/dev/browser-tests.ts');
  });

  it.each<[string, Workflow, string | RegExp, string, string]>([
    [
      'the root self-tests twice',
      'ci',
      'gate.sh test-packages',
      'gate.sh test',
      'run more than once: scripts/ci/__tests__/gate.test.ts (test, ci-selftest)',
    ],
    [
      'a second job with the self-tests',
      'ci',
      'run: bash scripts/ci/gate.sh boundaries',
      'run: pnpm run test:root',
      'run more than once: scripts/ci/__tests__/gate.test.ts (boundaries, ci-selftest)',
    ],
    [
      'no package tests',
      'ci',
      'gate.sh test-packages',
      'gate.sh lint',
      'no job runs packages/config/src/config.test.ts',
    ],
    [
      'a self-test shard that is gone',
      'ci',
      'shard: [scans, gates]',
      'shard: [gates]',
      'no job runs scripts/ci/__tests__/secret-scan.test.ts',
    ],
    [
      'the other self-test shard gone',
      'ci',
      'shard: [scans, gates]',
      'shard: [scans]',
      'no job runs scripts/ci/__tests__/gate.test.ts',
    ],
    [
      'a browser suite that is not run',
      'ci',
      'db-integration.sh --no-gate test:browser',
      'db-integration.sh db-check',
      'no job runs apps/web/e2e/keyboard.spec.ts',
    ],
    [
      'a database shard that is gone',
      'ci',
      'shard: [db-package, scripts, poc, other-suites]',
      'shard: [scripts, poc, other-suites]',
      'no job runs packages/db/test/migrate.db.test.ts',
    ],
    [
      'the database shard of the scripts that is gone',
      'ci',
      'shard: [db-package, scripts, poc, other-suites]',
      'shard: [db-package, poc, other-suites]',
      'no job runs scripts/ci/check-migrations/check-migrations.db.test.ts',
    ],
    [
      'the database shard of the prototypes that is gone',
      'post-merge',
      'shard: [db-package, scripts, poc, other-suites]',
      'shard: [db-package, scripts, other-suites]',
      'no job runs poc/common/test/proposals.db.test.ts',
    ],
    [
      'a database shard gone after a merge',
      'post-merge',
      'shard: [db-package, scripts, poc, other-suites]',
      'shard: [db-package, scripts, poc]',
      'no job runs packages/audit/test/audit.db.test.ts',
    ],
  ])('notices %s', (_, workflow, from, to, message) => {
    expect(problems(workflow, broken(workflow, from, to)).join('\n')).toContain(message);
  });

  it('notices a test file that no command collects', () => {
    const files = [...testFiles, 'infra/new.test.ts'];
    expect(problems('ci', text('ci'), files)).toEqual(['no job runs infra/new.test.ts']);
  });

  it.each<[string, string, string]>([
    ['a shard the split does not have', 'shard: [scans, gates]', 'shard: [scans, gates, more]'],
    ['a command it does not know', 'gate.sh test-packages', 'gate.sh test-some'],
  ])('refuses %s', (_, from, to) => {
    expect(() => problems('ci', broken('ci', from, to))).toThrow();
  });
});
