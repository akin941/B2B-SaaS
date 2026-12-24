/**
 * Structure of the workflows. `problems` lists every broken rule; the real files must have none,
 * and each rule is shown to fire on a deliberately broken copy.
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REQUIRED_JOBS, selftestJobProblems } from '../gate-contract.ts';
import { LEAK_SHARDS } from '../leak-shards.ts';
import { shardNames } from '../suite-shards.ts';
import { root } from './helpers.ts';

interface Step {
  uses?: string;
  shell?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  name?: string;
  needs?: string[];
  if?: string | boolean;
  uses?: string;
  defaults?: unknown;
  permissions?: Record<string, string> | string;
  steps?: Step[];
  env?: Record<string, string>;
}
interface Workflow {
  concurrency?: unknown;
  defaults?: unknown;
  on: Record<string, { types?: string[]; branches?: string[] } | null>;
  permissions?: Record<string, string> | string;
  jobs: Record<string, Job>;
}
type Files = Record<string, string>;

const CI = '.github/workflows/ci.yml';
const SETUP = '.github/actions/setup/action.yml';
const POST_MERGE = '.github/workflows/post-merge.yml';
const NIGHTLY = '.github/workflows/nightly.yml';
const BRANCH_PUSH = '.github/workflows/branch-push.yml';
const GUARD_CONDITION = "github.event_name == 'pull_request' && github.base_ref == 'main'";
const GUARD_ENV = {
  BASE_SHA: 'github.event.pull_request.base.sha',
  HEAD_SHA: 'github.event.pull_request.head.sha',
  PR_NUMBER: 'github.event.pull_request.number',
  PR_LABELS: 'toJSON(github.event.pull_request.labels.*.name)',
  EVENT_ACTION: 'github.event.action',
  EVENT_LABEL: 'github.event.label.name',
  GITHUB_TOKEN: 'github.token',
};
/**
 * What the migration check compares with: the commit before a push to next or main, else the
 * target branch. Exact, because a base equal to the head would compare nothing.
 */
const DB_CHECK_BASE =
  "${{ github.event_name == 'push' && (github.ref_name == 'next' || github.ref_name == 'main') && " +
  "github.event.before || github.base_ref && format('origin/{0}', github.base_ref) || 'origin/next' }}";
const NAMES: Record<string, string> = {
  gate: "${{ github.event_name == 'pull_request' && 'gate' || 'gate (push)' }}",
  'promotion-guard': `\${{ ${GUARD_CONDITION} && 'promotion-guard' || 'promotion-guard (not applicable)' }}`,
};
/** What each job that `gate` needs must run. */
const COMMANDS: Record<string, string> = {
  typecheck: 'bash scripts/ci/gate.sh typecheck',
  lint: 'bash scripts/ci/gate.sh lint format',
  boundaries: 'bash scripts/ci/gate.sh boundaries',
  test: 'bash scripts/ci/gate.sh test-packages',
  'ci-selftest': 'node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
  'test-tamper': 'bash scripts/ci/gate.sh test-tamper',
  'secret-scan': 'bash scripts/ci/gate.sh secret-scan',
  'supply-chain': 'bash scripts/ci/gate.sh dependency-policy sbom',
  'db-tests': 'bash scripts/ci/db-integration.sh db-tests',
  'db-leak': 'bash scripts/ci/db-integration.sh db-leak',
  'db-check': 'bash scripts/ci/db-integration.sh db-check',
  browser: 'bash scripts/ci/db-integration.sh --no-gate test:browser',
  'select-targets': 'node scripts/ci/select-targets.ts --ci --out dist/selection.json',
};
/** Jobs that compare commits: they need the history and the two ends of the pull request. */
const COMPARING = ['test-tamper', 'secret-scan', 'supply-chain', 'select-targets'];
const ENDS = {
  BASE_SHA: '${{ github.event.pull_request.base.sha }}',
  HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
};
const COMPARED: Record<string, Record<string, string>> = {
  'test-tamper': { ...ENDS, BEFORE_SHA: '${{ github.event.before }}' },
  'secret-scan': { ...ENDS, BEFORE_SHA: '${{ github.event.before }}' },
  'supply-chain': ENDS,
  'select-targets': {
    ...ENDS,
    PR_LABELS: '${{ toJSON(github.event.pull_request.labels.*.name) }}',
  },
};
/** The job whose result only `gate` may read: nothing is skipped on its advice. */
const SHADOW = 'select-targets';
/**
 * The one job outside `gate.needs`: it only records, so no result may depend on it. Its shape is
 * exact, so that the exception cannot carry anything else.
 */
const RECORD = 'selection-record';
const RECORD_JOB = {
  name: RECORD,
  needs: [
    'typecheck',
    'lint',
    'boundaries',
    'test',
    'ci-selftest',
    'db-tests',
    'db-leak',
    'db-check',
  ],
  if: '${{ !cancelled() }}',
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': 5,
  env: { ...ENDS, PR_LABELS: '${{ toJSON(github.event.pull_request.labels.*.name) }}' },
  steps: [
    {
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: { 'fetch-depth': 0, 'persist-credentials': false },
    },
    {
      uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
      with: { 'node-version-file': '.node-version', 'package-manager-cache': false },
    },
    {
      run: 'node scripts/ci/selection-record.ts --out dist/selection-record.json',
      env: { NEEDS_JSON: '${{ toJSON(needs) }}' },
    },
    {
      uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
      with: {
        name: 'selection-record',
        path: 'dist/selection-record.json',
        'if-no-files-found': 'ignore',
      },
    },
  ],
};

/** The database jobs: one per part of the gate's `db` step, the same in all three workflows. */
const DATABASE_JOBS = ['db-tests', 'db-leak', 'db-check'] as const;
type DatabaseJob = (typeof DATABASE_JOBS)[number];
/** What the migration check of each workflow compares with. */
const DATABASE_BASES: Record<string, string> = {
  [CI]: DB_CHECK_BASE,
  [POST_MERGE]: '${{ github.event.before }}',
  [NIGHTLY]: 'HEAD~1',
};

/**
 * The whole job, exactly: no condition, matrix entry, step or variable can be added to one without
 * this file saying so, and no workflow can drift from the others.
 */
function databaseJob(id: DatabaseJob, base: string): unknown {
  const env = { COMPOSE_PROJECT_NAME: 'aibos-ci' };
  const own = {
    'db-tests': {
      'timeout-minutes': 20,
      strategy: { 'fail-fast': false, matrix: { shard: shardNames('db-tests') } },
      env: { ...env, DB_SHARD: '${{ matrix.shard }}' },
    },
    'db-leak': {
      'timeout-minutes': 25,
      // A shard removed here would leave its files unrun with every job green.
      strategy: { 'fail-fast': false, matrix: { shard: Object.keys(LEAK_SHARDS) } },
      env: { ...env, DB_SHARD: '${{ matrix.shard }}' },
    },
    'db-check': { 'timeout-minutes': 10, env: { ...env, DB_CHECK_BASE: base } },
  }[id];
  return {
    name: id,
    'runs-on': 'ubuntu-24.04',
    ...own,
    steps: [
      {
        uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        with: { 'fetch-depth': 0, 'persist-credentials': false },
      },
      { uses: './.github/actions/setup' },
      { run: `bash scripts/ci/db-integration.sh ${id}` },
    ],
  };
}

function databaseProblems(files: Files): string[] {
  return Object.entries(DATABASE_BASES).flatMap(([file, base]) => {
    const doc = parse(files[file] ?? '') as Workflow | null;
    return DATABASE_JOBS.filter(
      (id) => !isDeepStrictEqual(doc?.jobs[id], databaseJob(id, base)),
    ).map((id) => `${file} ${id}: database job shape`);
  });
}

const CHECKOUT_HISTORY = {
  uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  with: { 'fetch-depth': 0, 'persist-credentials': false },
};

/** A job of a push run that reads a range of commits, exactly, like the database jobs. */
const rangeJob = (name: string, command: string, more: Step[] = [], env?: object): unknown => ({
  name,
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': 15,
  ...(env === undefined ? {} : { env }),
  steps: [
    CHECKOUT_HISTORY,
    { uses: './.github/actions/setup' },
    { run: `bash scripts/ci/gate.sh ${command}` },
    ...more,
  ],
});
/** What the scan and the tamper check need to read what a push replaced. */
const PUSHED = { BEFORE_SHA: '${{ github.event.before }}' };
const SBOM_UPLOAD = {
  uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  with: { name: 'sbom', path: 'dist/sbom/ai-business-os.cdx.json', 'if-no-files-found': 'error' },
};
const RANGE_JOBS: [file: string, id: string, shape: unknown][] = [
  [BRANCH_PUSH, 'secret-scan', rangeJob('secret-scan (branch push)', 'secret-scan', [], PUSHED)],
  [POST_MERGE, 'secret-scan', rangeJob('secret-scan', 'secret-scan', [], PUSHED)],
  [POST_MERGE, 'supply-chain', rangeJob('supply-chain', 'dependency-policy sbom', [SBOM_UPLOAD])],
  [POST_MERGE, 'test-tamper', rangeJob('test-tamper', 'test-tamper', [], PUSHED)],
];

function rangeProblems(files: Files): string[] {
  return RANGE_JOBS.filter(([file, id, shape]) => {
    const job = (parse(files[file] ?? '') as Workflow | null)?.jobs[id];
    return !isDeepStrictEqual(job, shape);
  }).map(([file, id]) => `${file} ${id}: range job shape`);
}

/** The checks a command stands for; an unknown command stands for itself. */
function checksOf(run: string): string[] {
  const gate = /^bash scripts\/ci\/gate\.sh ([a-z -]+)$/.exec(run)?.[1];
  if (gate !== undefined) return gate.split(' ');
  const database = /^bash scripts\/ci\/db-integration\.sh (db-[a-z]+)$/.exec(run)?.[1];
  if (database !== undefined) return [database];
  // test-distribution.test.ts shows that run-tests runs the files of both.
  if (run === 'node scripts/ci/run-tests.ts --out dist/test-reports') {
    return ['test-packages', 'selftest'];
  }
  if (run === 'node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"') return ['selftest'];
  return [run];
}

/** The checks of the steps that run whatever happened before. */
const checksOfJobs = (jobs: (Job | undefined)[]): string[] =>
  jobs.flatMap((job) =>
    job?.if === undefined
      ? (job?.steps ?? []).flatMap((step) =>
          step.run === undefined || step.if !== undefined ? [] : checksOf(step.run),
        )
      : [],
  );

/** A push to next or main runs no ci.yml: what `gate` checks has to run in post-merge.yml. */
function afterMergeProblems(files: Files): string[] {
  const ci = (parse(files[CI] ?? '') as Workflow).jobs;
  const merged = (parse(files[POST_MERGE] ?? '') as Workflow | null)?.jobs ?? {};
  const after = checksOfJobs(Object.values(merged));
  const needed = [ci['gate']?.needs ?? []].flat().filter((id) => id !== SHADOW);
  return checksOfJobs(needed.map((id) => ci[id]))
    .filter((check) => !after.includes(check))
    .map((check) => `${POST_MERGE}: nothing runs "${check}" after a merge`);
}

/** The installed browser of the runner image: nothing is downloaded. */
const BROWSER_ENV = {
  COMPOSE_PROJECT_NAME: 'aibos-ci',
  AIBOS_BROWSER_PATH: '/usr/bin/google-chrome',
};
/** The job of the browser suite, exactly, like the database jobs. */
const BROWSER_JOB = {
  name: 'browser',
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': 15,
  env: BROWSER_ENV,
  steps: [
    {
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: { 'persist-credentials': false },
    },
    { uses: './.github/actions/setup' },
    { run: 'bash scripts/ci/db-integration.sh --no-gate test:browser' },
  ],
};

function browserProblems(files: Files): string[] {
  return [CI, POST_MERGE]
    .filter((file) => {
      const job = (parse(files[file] ?? '') as Workflow | null)?.jobs['browser'];
      return !isDeepStrictEqual(job, BROWSER_JOB);
    })
    .map((file) => `${file} browser: job shape`);
}

/** The job of the root self-tests, exactly, like the database jobs. */
const SELFTEST_JOB = {
  name: 'ci-selftest',
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': 15,
  strategy: { 'fail-fast': false, matrix: { shard: shardNames('selftest') } },
  env: { SELFTEST_SHARD: '${{ matrix.shard }}' },
  steps: [
    {
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: { 'fetch-depth': 0, 'persist-credentials': false },
    },
    { uses: './.github/actions/setup' },
    { run: 'node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"' },
  ],
};

/** Which jobs take a shard from their matrix; their shapes are exact. */
const SHARDED = ['ci-selftest', 'db-tests', 'db-leak'];

/** A shard variable anywhere else would narrow a run that claims to be whole. */
function shardVariableProblems(file: string, doc: Workflow & { runs?: unknown }): string[] {
  // A composite action has no jobs.
  const all = doc.runs ? {} : doc.jobs;
  const jobs = Object.entries(all).filter(([id]) => !SHARDED.includes(id));
  const rest = JSON.stringify({ ...doc, jobs: Object.fromEntries(jobs) });
  return /DB_SHARD|SELFTEST_SHARD/i.test(rest) ? [`${file}: a stray shard variable`] : [];
}

/**
 * A shell of one's own can turn a step green without running it. The only values: the workflows'
 * default, and `bash` on the steps of a composite action, which has to name one.
 */
const DEFAULTS = { run: { shell: 'bash' } };

function shellProblems(file: string, doc: Workflow & { runs?: { steps: Step[] } }): string[] {
  const found: string[] = [];
  if (doc.runs) {
    for (const step of doc.runs.steps) {
      if (step.shell !== undefined && step.shell !== 'bash') found.push(`${file}: shell`);
    }
    return found;
  }
  if (doc.defaults !== undefined && !isDeepStrictEqual(doc.defaults, DEFAULTS)) {
    found.push(`${file}: workflow defaults`);
  }
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (job.defaults !== undefined) found.push(`${file} ${id}: job defaults`);
    if (job.steps?.some((step) => step.shell !== undefined)) found.push(`${file} ${id}: shell`);
  }
  return found;
}

function recordProblems(ci: Workflow): string[] {
  const found: string[] = [];
  // The whole job: an exception to a rule must not be able to carry anything else.
  if (!isDeepStrictEqual(ci.jobs[RECORD], RECORD_JOB)) found.push(`${RECORD}: shape`);
  if (Object.values(ci.jobs).some((other) => [other.needs ?? []].flat().includes(RECORD))) {
    found.push(`${RECORD}: a job depends on it`);
  }
  const test = ci.jobs['test'] as (Job & { outputs?: unknown }) | undefined;
  if (JSON.stringify(test?.outputs) !== '{"failed":"${{ steps.tests.outputs.failed }}"}') {
    found.push('test: failed tasks output');
  }
  return found;
}

/** Rules of every workflow about triggers, artifacts and names. */
function channelProblems(file: string, doc: Workflow): string[] {
  const found: string[] = [];
  const on = (typeof doc.on === 'string' ? { [doc.on]: null } : { ...doc.on }) as Record<
    string,
    { inputs?: unknown } | null
  >;
  if (JSON.stringify(on).includes('workflow_run')) found.push(`${file}: workflow_run`);
  if (on['workflow_dispatch']?.inputs !== undefined) found.push(`${file}: dispatch inputs`);
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (JSON.stringify(job).includes('download-artifact')) {
      found.push(`${file} ${id}: downloads an artifact`);
    }
    const required = file === CI && NAMES[id] !== undefined;
    if (!required && job.name?.includes('${{')) found.push(`${file} ${id}: computed name`);
    for (const step of job.steps ?? []) {
      const run = step.run ?? '';
      if (/select/i.test(run) && /GITHUB_(ENV|OUTPUT)/.test(run)) {
        found.push(`${file} ${id}: hands the selection on`);
      }
      if (file === CI && id !== SHADOW && run.includes('select-targets')) {
        found.push(`${file} ${id}: runs the selection`);
      }
    }
  }
  return found;
}

/** The only scripts that may name the selection: none of them is a gate. */
const SELECTION_SCRIPTS = [
  'select-targets.ts',
  'measure-escape.ts',
  'selection-record.ts',
  'full-suite-rules.ts',
];

/** A gate that read the selection would decide something on it. */
function readerProblems(sources: Files): string[] {
  return Object.entries(sources)
    .filter(([file]) => !SELECTION_SCRIPTS.includes(file.replace('scripts/ci/', '')))
    .filter(([file, text]) =>
      /select-targets|selection\.json|selection-record\.(ts|json)|--selection\b/.test(
        // The list of the jobs `gate` needs names every job, this one too: that line alone.
        file === 'scripts/ci/gate-contract.ts'
          ? text.replace(/^ {2}'select-targets',$/m, '')
          : text,
      ),
    )
    .map(([file]) => `${file}: reads the selection`);
}

/** What a job of a later tier runs, exactly: its commands, their conditions and its settings. */
interface Expected {
  runs: string[];
  env?: Record<string, string>;
  /** The environment of the conditional step. */
  stepEnv?: Record<string, string>;
  /** The step that may be conditional, by its position among the commands. */
  onFailure?: number;
  history?: boolean;
  needs?: string[];
}
const STATIC: Expected = {
  runs: [
    'bash scripts/ci/gate.sh typecheck lint format boundaries',
    'pnpm exec turbo run build --force',
  ],
};
const JOB_TIMES = 'node scripts/ci/job-times.ts';
const ESCAPE = (base: string, head: string) =>
  `node scripts/ci/select-targets.ts --base ${base} --head ${head} --out dist/selection.json\n` +
  'node scripts/ci/measure-escape.ts --selection dist/selection.json --reports dist/test-reports\n';
// The gate's `db` step is the one list of what the database jobs run.
const database = (base: string): Record<DatabaseJob, Expected> => {
  const job = (id: DatabaseJob, env: Record<string, string> = {}): Expected => ({
    runs: [`bash scripts/ci/db-integration.sh ${id}`],
    env: { COMPOSE_PROJECT_NAME: 'aibos-ci', ...env },
    history: true,
  });
  return {
    'db-tests': job('db-tests', { DB_SHARD: '${{ matrix.shard }}' }),
    'db-leak': job('db-leak', { DB_SHARD: '${{ matrix.shard }}' }),
    'db-check': job('db-check', { DB_CHECK_BASE: base }),
  };
};
const SECRET_SCAN: Expected = {
  runs: ['bash scripts/ci/gate.sh secret-scan'],
  env: PUSHED,
  history: true,
};
const TIERS: Record<string, { on: unknown; group: string; jobs: Record<string, Expected> }> = {
  [BRANCH_PUSH]: {
    on: { push: { 'branches-ignore': ['next', 'main'] } },
    group: 'branch-push-${{ github.run_id }}',
    jobs: { 'secret-scan': SECRET_SCAN },
  },
  [POST_MERGE]: {
    on: { push: { branches: ['next', 'main'] } },
    group: 'post-merge-${{ github.run_id }}',
    jobs: {
      static: STATIC,
      tests: {
        runs: [
          'node scripts/ci/run-tests.ts --out dist/test-reports',
          ESCAPE('"$BASE_SHA"', '"$HEAD_SHA"'),
        ],
        stepEnv: { BASE_SHA: '${{ github.event.before }}', HEAD_SHA: '${{ github.sha }}' },
        onFailure: 1,
        history: true,
      },
      ...database('${{ github.event.before }}'),
      browser: {
        runs: ['bash scripts/ci/db-integration.sh --no-gate test:browser'],
        env: BROWSER_ENV,
      },
      'secret-scan': SECRET_SCAN,
      'supply-chain': { runs: ['bash scripts/ci/gate.sh dependency-policy sbom'], history: true },
      'test-tamper': {
        runs: ['bash scripts/ci/gate.sh test-tamper'],
        env: PUSHED,
        history: true,
      },
      'job-times': {
        runs: [JOB_TIMES],
        needs: [
          'static',
          'tests',
          ...DATABASE_JOBS,
          'browser',
          'secret-scan',
          'supply-chain',
          'test-tamper',
        ],
      },
    },
  },
  [NIGHTLY]: {
    on: { schedule: [{ cron: '17 2 * * *' }], workflow_dispatch: null },
    group: 'nightly-${{ github.run_id }}',
    jobs: {
      static: STATIC,
      ...database('HEAD~1'),
      stability: {
        runs: [
          'bash scripts/ci/db-integration.sh --no-gate test:unstable test:browser',
          ESCAPE('HEAD~1', 'HEAD'),
        ],
        env: BROWSER_ENV,
        onFailure: 1,
        history: true,
      },
      'supply-chain': { runs: ['pnpm run dependency-policy --audit'], history: true },
      'secret-history': {
        runs: ['pnpm run gitleaks:install', 'pnpm run secret-scan --tree --history'],
        history: true,
      },
      'job-times': {
        runs: [JOB_TIMES],
        needs: ['static', ...DATABASE_JOBS, 'stability', 'supply-chain', 'secret-history'],
      },
    },
  },
};

function tierProblems(file: string, text: string): string[] {
  const tier = TIERS[file];
  if (!tier) return [];
  const doc = parse(text) as Workflow;
  const found: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(doc.on, tier.on)) found.push(`${file}: triggers`);
  if (!same(doc.concurrency, { group: tier.group, 'cancel-in-progress': false })) {
    found.push(`${file}: concurrency`);
  }
  if (!same(doc.permissions, { contents: 'read' })) found.push(`${file}: exact permissions`);
  if (!same(Object.keys(doc.jobs), Object.keys(tier.jobs))) found.push(`${file}: jobs`);
  for (const [id, expected] of Object.entries(tier.jobs)) {
    const job = doc.jobs[id];
    const where = `${file} ${id}`;
    const steps = job?.steps ?? [];
    const commands = steps.filter((step) => step.run !== undefined);
    if (
      !same(
        commands.map((step) => step.run),
        expected.runs,
      )
    ) {
      found.push(`${where}: commands`);
    }
    const conditions = steps.flatMap((step) =>
      step.if === undefined ? [] : [[step.run, step.if]],
    );
    const allowed =
      expected.onFailure === undefined ? [] : [[expected.runs[expected.onFailure], 'failure()']];
    if (!same(conditions, allowed)) found.push(`${where}: step condition`);
    if (job?.if !== (expected.needs ? 'always()' : undefined)) found.push(`${where}: condition`);
    if (!same(job?.needs, expected.needs)) found.push(`${where}: needs`);
    if (!same(job?.env, expected.env)) found.push(`${where}: env`);
    const stepEnv = steps.find((step) => step.if !== undefined)?.env;
    if (!same(stepEnv, expected.stepEnv)) found.push(`${where}: step env`);
    if (expected.history && steps[0]?.with?.['fetch-depth'] !== 0) found.push(`${where}: history`);
  }
  return found;
}

/** Shadow means: the selection decides nothing. */
function shadowProblems(ci: Workflow): string[] {
  const found: string[] = [];
  if ((ci.jobs[SHADOW] as { outputs?: unknown } | undefined)?.outputs !== undefined) {
    found.push(`${SHADOW}: publishes outputs`);
  }
  for (const [id, job] of Object.entries(ci.jobs)) {
    const text = JSON.stringify(job);
    if (id === SHADOW) continue;
    const refers =
      String(job.if ?? '').includes(SHADOW) ||
      new RegExp(`needs(\\.|\\[\\W*)${SHADOW}`).test(text) ||
      (id !== 'gate' && [job.needs ?? []].flat().includes(SHADOW));
    if (refers) found.push(`${id}: depends on the shadow selection`);
  }
  return found;
}
const CONCURRENCY = {
  group:
    "ci-${{ github.event_name }}-${{ github.event_name == 'push' && github.run_id || github.ref }}",
  'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
};

const real: Files = Object.fromEntries(
  globSync(['.github/workflows/*.{yml,yaml}', '.github/actions/**/action.{yml,yaml}'], {
    cwd: root,
  }).map((file) => [file, readFileSync(join(root, file), 'utf8')]),
);

function problems(files: Files): string[] {
  const found: string[] = [];
  const stepsOf: [string, Step[]][] = [];
  for (const [file, text] of Object.entries(files)) {
    if (text.includes('pull_request_target')) found.push(`${file}: pull_request_target`);
    if (text.includes('continue-on-error')) found.push(`${file}: continue-on-error`);
    // Only the post-merge run may write a cache; everywhere else restoring is the most.
    if (file !== POST_MERGE && /actions\/cache(\/save)?@/.test(text)) {
      found.push(`${file}: writes a cache`);
    }
    found.push(...tierProblems(file, text));
    if (/\bsecrets\b/.test(text)) found.push(`${file}: secrets`);
    // Only leak-shards.ts sets it, from DB_SHARD: anywhere else it would narrow a whole run.
    if (/LEAK_MUTATION_SHARD/i.test(text)) found.push(`${file}: names the mutation shard variable`);
    const doc = parse(text) as Workflow & { runs?: { steps: Step[] } };
    found.push(...shardVariableProblems(file, doc));
    found.push(...shellProblems(file, doc));
    if (doc.runs) {
      stepsOf.push([file, doc.runs.steps]);
      continue;
    }
    found.push(...channelProblems(file, doc));
    const top = doc.permissions;
    const readOnly =
      typeof top === 'object' && Object.values(top).every((level) => level === 'read');
    // ci.yml is exact; any other workflow must at least declare a read-only block.
    if (file === CI ? JSON.stringify(top) !== '{"contents":"read"}' : !readOnly) {
      found.push(`${file}: top-level permissions`);
    }
    for (const [id, job] of Object.entries(doc.jobs)) {
      // A job may call a reusable workflow instead of having steps: its `uses` is pinned too.
      stepsOf.push([`${file} ${id}`, job.uses ? [{ uses: job.uses }] : (job.steps ?? [])]);
      const granted = typeof job.permissions === 'object' ? Object.values(job.permissions) : [];
      if (typeof job.permissions === 'string' || granted.some((level) => level !== 'read')) {
        found.push(`${file} ${id}: write permission`);
      }
      if (file === CI && job.permissions && id !== 'promotion-guard')
        found.push(`${file} ${id}: permissions`);
      if (file !== CI && [id, job.name].some((n) => n === 'gate' || n === 'promotion-guard')) {
        found.push(`${file} ${id}: reuses a required check name`);
      }
    }
  }

  for (const [where, steps] of stepsOf) {
    for (const step of steps) {
      if (step.uses && !step.uses.startsWith('./') && !/@[0-9a-f]{40}$/.test(step.uses)) {
        found.push(`${where}: unpinned ${step.uses}`);
      }
      if (step.run?.includes('${{')) found.push(`${where}: expression inside run`);
    }
  }

  const ci = parse(files[CI] ?? '') as Workflow;
  found.push(...shadowProblems(ci));
  const triggers = JSON.stringify(ci.on);
  const expected = JSON.stringify({
    pull_request: {
      branches: ['next', 'main'],
      types: ['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled'],
    },
  });
  if (triggers !== expected) found.push('triggers');

  if (JSON.stringify(ci.concurrency) !== JSON.stringify(CONCURRENCY)) found.push('concurrency');

  const needs = ci.jobs['gate']?.needs ?? [];
  found.push(...recordProblems(ci));
  for (const [id, job] of Object.entries(ci.jobs)) {
    if (id === RECORD) continue;
    if (NAMES[id] !== undefined) {
      if (job.name !== NAMES[id]) found.push(`${id}: check name`);
      continue;
    }
    if (!needs.includes(id)) found.push(`${id}: missing from gate.needs`);
    if (job.name !== id) found.push(`${id}: check name`);
    const steps = job.steps ?? [];
    if (job.if !== undefined || steps.some((step) => step.if !== undefined)) {
      found.push(`${id}: conditional`);
    }
    if (COMMANDS[id] === undefined) found.push(`${id}: no expected command`);
    else if (!steps.some((step) => step.run === COMMANDS[id])) found.push(`${id}: command`);
  }
  for (const id of Object.keys(COMMANDS)) {
    if (!ci.jobs[id]) found.push(`${id}: job is gone`);
  }

  for (const id of ['test', 'ci-selftest', ...COMPARING]) {
    if (ci.jobs[id]?.steps?.[0]?.with?.['fetch-depth'] !== 0) found.push(`${id}: history`);
  }
  for (const id of COMPARING) {
    const job = ci.jobs[id];
    if (JSON.stringify(job?.env) !== JSON.stringify(COMPARED[id]))
      found.push(`${id}: compared commits`);
  }
  const report = ci.jobs['promotion-guard']?.steps?.[2];
  if (
    !report?.run?.includes('git show "$BASE_SHA:$script"') ||
    !report.run.includes('bash "$script" >> "$GITHUB_STEP_SUMMARY"') ||
    report.env?.['BASE_SHA'] !== ENDS.BASE_SHA
  ) {
    found.push('promotion-guard: report step');
  }

  found.push(...databaseProblems(files), ...browserProblems(files));
  // A deleted workflow breaks no rule of its own.
  for (const file of Object.keys(TIERS)) {
    if (files[file] === undefined) found.push(`${file}: missing`);
  }
  found.push(...rangeProblems(files), ...afterMergeProblems(files));
  // What the aggregator holds by itself, kept in step with ci.yml here.
  if (!isDeepStrictEqual([...needs].sort(), [...REQUIRED_JOBS].sort())) {
    found.push('gate.needs: not the list of the aggregator');
  }
  found.push(...selftestJobProblems(files[CI] ?? '', shardNames('selftest')));
  if (!isDeepStrictEqual(ci.jobs['ci-selftest'], SELFTEST_JOB)) {
    found.push('ci-selftest: shard job shape');
  }

  const gate = ci.jobs['gate'];
  if (gate?.if !== 'always()') found.push('gate: must run always()');
  const decide = gate?.steps?.find((step) => step.run === 'node scripts/ci/aggregate-gate.ts');
  if (decide?.env?.['NEEDS_JSON'] !== '${{ toJSON(needs) }}' || decide.if !== undefined) {
    found.push('gate: decision step');
  }

  const times = gate?.steps?.find((step) => step.run === JOB_TIMES);
  if (times?.if !== 'always()' || times.env?.['GITHUB_TOKEN'] !== '${{ github.token }}') {
    found.push('gate: job times step');
  }

  const guard = ci.jobs['promotion-guard'];
  if (guard?.if !== undefined) found.push('promotion-guard: a skipped job counts as passed');
  const guardSteps = guard?.steps ?? [];
  const conditions = guardSteps.map((step) => step.if);
  const pullRequest = "github.event_name == 'pull_request'";
  const elsewhere = `${pullRequest} && github.base_ref != 'main'`;
  const expectedConditions = [
    pullRequest,
    pullRequest,
    elsewhere,
    GUARD_CONDITION,
    GUARD_CONDITION,
  ];
  if (JSON.stringify(conditions) !== JSON.stringify(expectedConditions)) {
    found.push('promotion-guard: step condition');
  }
  const check = guardSteps.find((step) => step.env?.['PR_LABELS'] !== undefined);
  if (
    Object.entries(GUARD_ENV).some(([name, value]) => check?.env?.[name] !== `\${{ ${value} }}`)
  ) {
    found.push('promotion-guard: decision step');
  }
  const script = check?.run ?? '';
  if (
    !script.includes('git archive "$BASE_SHA" scripts/ci') ||
    !script.includes('bash "$base/scripts/ci/run-promotion-guard.sh"') ||
    !script.includes('\nbash scripts/ci/run-promotion-guard.sh\n')
  ) {
    found.push('promotion-guard: base copy');
  }
  if (guardSteps[0]?.with?.['fetch-depth'] !== 0) found.push('promotion-guard: history');
  // Nothing of the pull request may be installed or run before the base copy of the guard.
  const tools = guardSteps[3];
  const needed = [
    'ref="$BASE_SHA"',
    'show "$ref:pnpm-lock.yaml"',
    'npm pack "typescript@$version" --ignore-scripts',
    'openssl dgst -sha512 -binary "$archive"',
    '"$actual" != "$expected"',
    'touch tamper-tools/typescript-from-head',
  ];
  if (
    needed.some((text) => !tools?.run?.includes(text)) ||
    /\b(npm (install|ci)|pnpm (install|i)\b|corepack)/.test(tools?.run ?? '') ||
    guardSteps.some((step) => step.uses?.startsWith('./')) ||
    check?.env?.['TAMPER_TYPESCRIPT_FROM'] !== '${{ runner.temp }}/tamper-tools'
  ) {
    found.push('promotion-guard: typescript');
  }

  if (!files[SETUP]?.includes('run: bash scripts/ci/gate.sh install\n')) {
    found.push('setup: frozen install');
  }
  return found;
}

/** The real files with one piece of text replaced; fails if the text is not there. */
function broken(file: string, from: string | RegExp, to: string): Files {
  const text = real[file] ?? '';
  // A first capture group is kept: it anchors the match to one job.
  const changed = text.replace(from, (...match: unknown[]) =>
    typeof match[1] === 'string' ? match[1] + to : to,
  );
  expect(changed, String(from)).not.toBe(text);
  return { ...real, [file]: changed };
}

describe('workflow structure', () => {
  it('finds no problem in the real workflows', () => {
    expect(Object.keys(real)).toEqual(
      expect.arrayContaining([SETUP, CI, BRANCH_PUSH, POST_MERGE, NIGHTLY]),
    );
    expect(problems(real)).toEqual([]);
  });

  it.each<[string, string, string | RegExp, string, string]>([
    [
      'a job outside gate.needs',
      CI,
      '  gate:\n',
      '  extra:\n    name: extra\n    runs-on: x\n    steps: []\n  gate:\n',
      'extra: missing from gate.needs',
    ],
    [
      'a job dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)boundaries, test, /,
      'boundaries, ',
      'test: missing from gate.needs',
    ],
    [
      'pull_request_target',
      CI,
      '  pull_request:\n',
      '  pull_request_target:\n  pull_request:\n',
      'pull_request_target',
    ],
    [
      'an action pinned to a tag',
      CI,
      /checkout@[0-9a-f]{40}/,
      'checkout@v7',
      'unpinned actions/checkout@v7',
    ],
    [
      'a short SHA in the composite action',
      SETUP,
      /setup-node@[0-9a-f]{40}/,
      'setup-node@8fccf15',
      'unpinned',
    ],
    ['a write permission', CI, 'pull-requests: read', 'pull-requests: write', 'write permission'],
    [
      'write access at the top',
      CI,
      'permissions:\n  contents: read',
      'permissions: write-all',
      'top-level permissions',
    ],
    [
      'event data inside run',
      CI,
      'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
      'run: echo "${{ github.event.pull_request.title }}"',
      'expression inside run',
    ],
    [
      'continue-on-error',
      CI,
      '    timeout-minutes: 15\n',
      '    continue-on-error: true\n',
      'continue-on-error',
    ],
    ['a secret', CI, "PROMPT: '0'", 'PROMPT: ${{ secrets.TOKEN }}', 'secrets'],
    ['a gate that can be skipped', CI, 'if: always()', 'if: success()', 'gate: must run always()'],
    [
      'a conditional job',
      CI,
      '    name: lint\n',
      '    name: lint\n    if: false\n',
      'lint: conditional',
    ],
    [
      'a hollow job',
      CI,
      'run: bash scripts/ci/gate.sh test-packages',
      "run: 'true'",
      'test: command',
    ],
    ['a push run named gate', CI, "|| 'gate (push)'", "|| 'gate'", 'gate: check name'],
    [
      'a guard name on other runs',
      CI,
      "'promotion-guard (not applicable)'",
      "'promotion-guard'",
      'promotion-guard: check name',
    ],
    [
      'a skippable guard',
      CI,
      '  promotion-guard:\n',
      '  promotion-guard:\n    if: false\n',
      'a skipped job counts as passed',
    ],
    [
      'a narrower guard step',
      CI,
      "base_ref == 'main'\n        run:",
      "base_ref == 'other'\n        run:",
      'promotion-guard: step condition',
    ],
    [
      'a shallow guard checkout',
      CI,
      /( {2}promotion-guard:[\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'promotion-guard: history',
    ],
    [
      'a shallow checkout in db-tests',
      CI,
      /( {2}db-tests:\n {4}name: [\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'ci.yml db-tests: database job shape',
    ],
    [
      'db-tests on a developer project',
      CI,
      /( {2}db-tests:\n {4}name: [\s\S]*?)aibos-ci/,
      'aibos',
      'ci.yml db-tests: database job shape',
    ],
    [
      'db-tests that checks nothing',
      CI,
      'run: bash scripts/ci/db-integration.sh db-tests',
      "run: 'true'",
      'db-tests: command',
    ],
    [
      'db-tests dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)db-tests, /,
      '',
      'db-tests: missing from gate.needs',
    ],
    [
      'db-tests that is gone',
      CI,
      / {2}db-tests:\n {4}name: [\s\S]*?db-integration\.sh db-tests\n/,
      '',
      'db-tests: job is gone',
    ],
    [
      'a conditional db-tests',
      CI,
      '    name: db-tests\n',
      '    name: db-tests\n    if: false\n',
      'db-tests: conditional',
    ],
    [
      'db-tests with its own limit after a merge',
      POST_MERGE,
      /( {2}db-tests:\n {4}name: [\s\S]*?)timeout-minutes: \d+/,
      'timeout-minutes: 60',
      'post-merge.yml db-tests: database job shape',
    ],
    [
      'db-tests that differs at night',
      NIGHTLY,
      'db-integration.sh db-tests',
      'db-integration.sh db-tests test:unstable',
      'nightly.yml db-tests: database job shape',
    ],
    [
      'a shallow checkout in db-leak',
      CI,
      /( {2}db-leak:\n {4}name: [\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'ci.yml db-leak: database job shape',
    ],
    [
      'db-leak on a developer project',
      CI,
      /( {2}db-leak:\n {4}name: [\s\S]*?)aibos-ci/,
      'aibos',
      'ci.yml db-leak: database job shape',
    ],
    [
      'db-leak that checks nothing',
      CI,
      'run: bash scripts/ci/db-integration.sh db-leak',
      "run: 'true'",
      'db-leak: command',
    ],
    [
      'db-leak dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)db-leak, /,
      '',
      'db-leak: missing from gate.needs',
    ],
    [
      'db-leak that is gone',
      CI,
      / {2}db-leak:\n {4}name: [\s\S]*?db-integration\.sh db-leak\n/,
      '',
      'db-leak: job is gone',
    ],
    [
      'a conditional db-leak',
      CI,
      '    name: db-leak\n',
      '    name: db-leak\n    if: false\n',
      'db-leak: conditional',
    ],
    [
      'db-leak with its own limit after a merge',
      POST_MERGE,
      /( {2}db-leak:\n {4}name: [\s\S]*?)timeout-minutes: \d+/,
      'timeout-minutes: 60',
      'post-merge.yml db-leak: database job shape',
    ],
    [
      'db-leak that differs at night',
      NIGHTLY,
      'db-integration.sh db-leak',
      'db-integration.sh db-leak test:unstable',
      'nightly.yml db-leak: database job shape',
    ],
    [
      'a shallow checkout in db-check',
      CI,
      /( {2}db-check:\n {4}name: [\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'ci.yml db-check: database job shape',
    ],
    [
      'db-check on a developer project',
      CI,
      /( {2}db-check:\n {4}name: [\s\S]*?)aibos-ci/,
      'aibos',
      'ci.yml db-check: database job shape',
    ],
    [
      'db-check that checks nothing',
      CI,
      'run: bash scripts/ci/db-integration.sh db-check',
      "run: 'true'",
      'db-check: command',
    ],
    [
      'the browser suite dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)browser, /,
      '',
      'browser: missing from gate.needs',
    ],
    [
      'a conditional browser suite',
      CI,
      '    name: browser\n',
      '    name: browser\n    if: false\n',
      'browser: conditional',
    ],
    [
      'a browser suite without the browser',
      CI,
      /( {2}browser:\n {4}name: [\s\S]*?)\/usr\/bin\/google-chrome/,
      '',
      'ci.yml browser: job shape',
    ],
    [
      'a browser suite that runs nothing after a merge',
      POST_MERGE,
      'db-integration.sh --no-gate test:browser',
      'db-integration.sh --no-gate typecheck',
      'post-merge.yml browser: job shape',
    ],
    [
      'db-check dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)db-check, /,
      '',
      'db-check: missing from gate.needs',
    ],
    [
      'db-check that is gone',
      CI,
      / {2}db-check:\n {4}name: [\s\S]*?db-integration\.sh db-check\n/,
      '',
      'db-check: job is gone',
    ],
    [
      'a conditional db-check',
      CI,
      '    name: db-check\n',
      '    name: db-check\n    if: false\n',
      'db-check: conditional',
    ],
    [
      'db-check with its own limit after a merge',
      POST_MERGE,
      /( {2}db-check:\n {4}name: [\s\S]*?)timeout-minutes: \d+/,
      'timeout-minutes: 60',
      'post-merge.yml db-check: database job shape',
    ],
    [
      'db-check that differs at night',
      NIGHTLY,
      'db-integration.sh db-check',
      'db-integration.sh db-check test:unstable',
      'nightly.yml db-check: database job shape',
    ],
    [
      'a database check against its own commit',
      CI,
      /DB_CHECK_BASE: .*/,
      'DB_CHECK_BASE: HEAD',
      'ci.yml db-check: database job shape',
    ],
    [
      'a push to next compared with itself',
      CI,
      'github.event.before ||',
      'github.sha ||',
      'ci.yml db-check: database job shape',
    ],
    [
      'a shard removed from the matrix',
      CI,
      'mutation-2, ',
      '',
      'ci.yml db-leak: database job shape',
    ],
    [
      'a shard removed after a merge',
      POST_MERGE,
      'mutation-4, ',
      '',
      'post-merge.yml db-leak: database job shape',
    ],
    [
      'a shard removed at night',
      NIGHTLY,
      ', catalog-and-behaviour]',
      ']',
      'nightly.yml db-leak: database job shape',
    ],
    [
      'a shard the matrix does not deal out',
      CI,
      'mutation-4, ',
      'mutation-4, mutation-5, ',
      'ci.yml db-leak: database job shape',
    ],
    [
      'a shard the script does not know',
      CI,
      'catalog-and-behaviour]',
      'catalog]',
      'ci.yml db-leak: database job shape',
    ],
    [
      'a matrix that excludes a shard',
      CI,
      'catalog-and-behaviour]\n',
      'catalog-and-behaviour]\n        exclude:\n          - shard: mutation-1\n',
      'ci.yml db-leak: database job shape',
    ],
    [
      'shards that cancel each other',
      CI,
      /( {2}db-leak:\n {4}name: [\s\S]*?)fail-fast: false/,
      'fail-fast: true',
      'ci.yml db-leak: database job shape',
    ],
    [
      'a shard that the job does not pass on',
      CI,
      /( {2}db-leak:\n {4}name: [\s\S]*?)DB_SHARD: \$\{\{ matrix\.shard \}\}/,
      'DB_SHARD: mutation-1',
      'ci.yml db-leak: database job shape',
    ],
    [
      'a variable on the step that overrides the shard',
      CI,
      'run: bash scripts/ci/db-integration.sh db-leak\n',
      'run: bash scripts/ci/db-integration.sh db-leak\n        env:\n          DB_SHARD: mutation-1\n',
      'ci.yml db-leak: database job shape',
    ],
    [
      'the self-tests dropped from gate.needs',
      CI,
      /( {2}gate:\n[\s\S]*?)ci-selftest, /,
      '',
      'ci-selftest: missing from gate.needs',
    ],
    [
      'a self-test shard removed',
      CI,
      'shard: [scans, gates]',
      'shard: [gates]',
      'ci-selftest: shard job shape',
    ],
    [
      'a self-test shard added',
      CI,
      'shard: [scans, gates]',
      'shard: [scans, gates, more]',
      'ci-selftest: shard job shape',
    ],
    [
      'self-test shards that cancel each other',
      CI,
      /( {2}ci-selftest:\n[\s\S]*?)fail-fast: false/,
      'fail-fast: true',
      'ci-selftest: shard job shape',
    ],
    [
      'a self-test shard the job does not pass on',
      CI,
      'SELFTEST_SHARD: ${{ matrix.shard }}',
      'SELFTEST_SHARD: gates',
      'ci-selftest: shard job shape',
    ],
    ['a database shard removed', CI, 'db-package, ', '', 'ci.yml db-tests: database job shape'],
    [
      'the database shard of the scripts removed',
      CI,
      'scripts, poc, ',
      'poc, ',
      'ci.yml db-tests: database job shape',
    ],
    [
      'the database shard of the prototypes removed',
      CI,
      'scripts, poc, ',
      'scripts, ',
      'ci.yml db-tests: database job shape',
    ],
    [
      'a database shard removed after a merge',
      POST_MERGE,
      ', other-suites]',
      ']',
      'post-merge.yml db-tests: database job shape',
    ],
    [
      'a database shard added at night',
      NIGHTLY,
      'other-suites]',
      'other-suites, more]',
      'nightly.yml db-tests: database job shape',
    ],
    [
      'a shard variable for every job',
      CI,
      "PROMPT: '0'",
      "PROMPT: '0'\n  DB_SHARD: db-package",
      'ci.yml: a stray shard variable',
    ],
    [
      'a shard variable on another job',
      CI,
      '    name: test\n',
      '    name: test\n    env:\n      SELFTEST_SHARD: gates\n',
      'ci.yml: a stray shard variable',
    ],
    [
      'a shard variable on a later tier',
      NIGHTLY,
      '  stability:\n    name: stability\n',
      '  stability:\n    name: stability\n    strategy:\n      matrix:\n        DB_SHARD: [x]\n',
      'nightly.yml: a stray shard variable',
    ],
    [
      'a needed job the aggregator does not list',
      CI,
      /( {2}gate:\n[\s\S]*?)select-targets\]/,
      'select-targets, extra]',
      'gate.needs: not the list of the aggregator',
    ],
    [
      'a self-test step the aggregator does not expect',
      CI,
      'selftest "$SELFTEST_SHARD"',
      'selftest "$SELFTEST_SHARD" || true',
      'ci.yml: the ci-selftest job differs',
    ],
    ['a dropped trigger type', CI, ', unlabeled', '', 'triggers'],
    [
      'a needed job with no expected command',
      CI,
      '  gate:\n',
      "  other-scan:\n    name: other-scan\n    runs-on: x\n    steps:\n      - run: 'true'\n  gate:\n",
      'other-scan: no expected command',
    ],
    [
      'no base copy of the guard',
      CI,
      'git archive "$BASE_SHA" scripts/ci',
      'git archive HEAD scripts/ci',
      'promotion-guard: base copy',
    ],
    [
      'an approval without the event',
      CI,
      'EVENT_ACTION: ${{ github.event.action }}',
      'EVENT_ACTION: labeled',
      'promotion-guard: decision step',
    ],
    [
      'a report step on main',
      CI,
      "base_ref != 'main'",
      "base_ref == 'main'",
      'promotion-guard: step condition',
    ],
    [
      'a hollow tamper check',
      CI,
      'run: bash scripts/ci/gate.sh test-tamper',
      "run: 'true'",
      'test-tamper: command',
    ],
    [
      'a tamper check outside gate',
      CI,
      ', test-tamper, ',
      ', ',
      'test-tamper: missing from gate.needs',
    ],
    [
      'a shallow tamper check',
      CI,
      /( {2}test-tamper:[\s\S]*?)fetch-depth: 0\n/,
      '',
      'test-tamper: history',
    ],
    [
      'a tamper check without the previous head',
      CI,
      /( {2}test-tamper:[\s\S]*?)BEFORE_SHA: \$\{\{ github\.event\.before \}\}/,
      '',
      'test-tamper: compared commits',
    ],
    [
      'an install of the pull request in the guard',
      CI,
      'npm pack "typescript@$version" --ignore-scripts --silent',
      'pnpm install',
      'promotion-guard: typescript',
    ],
    [
      'a TypeScript archive that is not compared with the lockfile',
      CI,
      '"$actual" != "$expected"',
      '"$actual" != "$actual"',
      'promotion-guard: typescript',
    ],
    [
      'a hash from the checkout instead of the named commit',
      CI,
      'show "$ref:pnpm-lock.yaml"',
      'show "HEAD:pnpm-lock.yaml"',
      'promotion-guard: typescript',
    ],
    [
      'a head version that is not flagged',
      CI,
      'touch tamper-tools/typescript-from-head',
      'true',
      'promotion-guard: typescript',
    ],
    [
      'a guard that takes TypeScript from the checkout',
      CI,
      'TAMPER_TYPESCRIPT_FROM: ${{ runner.temp }}/tamper-tools',
      'TAMPER_TYPESCRIPT_FROM: .',
      'promotion-guard: typescript',
    ],
    [
      'a hollow secret scan',
      CI,
      'run: bash scripts/ci/gate.sh secret-scan',
      "run: 'true'",
      'secret-scan: command',
    ],
    [
      'a supply chain job without the policy',
      CI,
      'gate.sh dependency-policy sbom',
      'gate.sh sbom',
      'supply-chain: command',
    ],
    ['a secret scan outside gate', CI, ', secret-scan, ', ', ', 'secret-scan: missing from gate'],
    [
      'a shallow secret scan',
      CI,
      /( {2}secret-scan:[\s\S]*?)fetch-depth: 0\n/,
      '',
      'secret-scan: history',
    ],
    [
      'a supply chain job that compares something else',
      CI,
      /( {2}supply-chain:[\s\S]*?)HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/,
      '',
      'supply-chain: compared commits',
    ],
    [
      'an artifact action pinned to a tag',
      CI,
      /upload-artifact@[0-9a-f]{40}/,
      'upload-artifact@v7',
      'unpinned actions/upload-artifact@v7',
    ],
    [
      'a report without the base copy',
      CI,
      'git show "$BASE_SHA:$script"',
      'git show "HEAD:$script"',
      'promotion-guard: report step',
    ],
    [
      'shallow self-tests',
      CI,
      /( {2}ci-selftest:[\s\S]*?)fetch-depth: 0\n/,
      '',
      'ci-selftest: history',
    ],
    [
      'cancelled push runs',
      CI,
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
      'cancel-in-progress: true',
      'concurrency',
    ],
    [
      'push runs that share a queue',
      CI,
      'github.run_id || github.ref',
      'github.ref || github.ref',
      'concurrency',
    ],
    [
      'a secret scan without the previous head',
      CI,
      'BEFORE_SHA: ${{ github.event.before }}',
      "BEFORE_SHA: ''",
      'secret-scan: compared commits',
    ],
    [
      'no job times in the gate',
      CI,
      'run: node scripts/ci/job-times.ts',
      "run: 'true'",
      'job times',
    ],
    [
      'a selection handed on through the outputs',
      CI,
      'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
      'run: node scripts/ci/select-targets.ts --ci >> "$GITHUB_OUTPUT"',
      'ci-selftest: hands the selection on',
    ],
    [
      'a selection handed on through the environment',
      CI,
      'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
      'run: cat dist/selection.json >> "$GITHUB_ENV"',
      'ci-selftest: hands the selection on',
    ],
    [
      'another job that runs the selection',
      CI,
      'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
      'run: node scripts/ci/select-targets.ts --ci',
      'ci-selftest: runs the selection',
    ],
    [
      'a workflow started by another',
      POST_MERGE,
      '  push:\n',
      '  workflow_run:\n    workflows: [ci]\n  push:\n',
      'post-merge.yml: workflow_run',
    ],
    [
      'a nightly run with an input',
      NIGHTLY,
      'workflow_dispatch:',
      'workflow_dispatch:\n    inputs:\n      only:\n        type: string',
      'nightly.yml: dispatch inputs',
    ],
    [
      'a computed job name',
      NIGHTLY,
      'name: static',
      "name: ${{ 'gate' }}",
      'static: computed name',
    ],
    [
      'a job that needs the record',
      CI,
      'db-check, test-tamper, select-targets]',
      'db-check, test-tamper, select-targets, selection-record]',
      'selection-record: a job depends on it',
    ],
    [
      'a record job that does more',
      CI,
      'run: node scripts/ci/selection-record.ts --out dist/selection-record.json',
      'run: node scripts/ci/selection-record.ts --out dist/selection-record.json && true',
      'selection-record: shape',
    ],
    [
      'a record of cancelled runs only',
      CI,
      'if: ${{ !cancelled() }}',
      'if: cancelled()',
      'selection-record: shape',
    ],
    [
      'no failed tasks for the record',
      CI,
      'failed: ${{ steps.tests.outputs.failed }}',
      'failed: none',
      'test: failed tasks output',
    ],
    [
      'a step with a shell of its own',
      CI,
      '      - id: tests\n',
      '      - id: tests\n        shell: bash -c true {0}\n',
      'ci.yml test: shell',
    ],
    [
      'job defaults',
      CI,
      '    name: test\n',
      '    name: test\n    defaults:\n      run:\n        shell: bash -c true {0}\n',
      'ci.yml test: job defaults',
    ],
    [
      'other workflow defaults',
      NIGHTLY,
      'shell: bash',
      'shell: bash -c true {0}',
      'nightly.yml: workflow defaults',
    ],
    [
      'a shell in the composite action',
      SETUP,
      'shell: bash',
      'shell: bash -c true {0}',
      'action.yml: shell',
    ],
    [
      'outputs of the record',
      CI,
      '    name: selection-record\n',
      '    name: selection-record\n    outputs:\n      a: b\n',
      'selection-record: shape',
    ],
    [
      'a shell in the record',
      CI,
      '      - run: node scripts/ci/selection-record.ts',
      '      - shell: bash\n        run: node scripts/ci/selection-record.ts',
      'selection-record: shape',
    ],
    [
      'another ref in the record',
      CI,
      /( {2}selection-record:[\s\S]*?fetch-depth: 0\n)/,
      '          ref: next\n',
      'selection-record: shape',
    ],
    [
      'credentials left in the record',
      CI,
      /( {2}selection-record:[\s\S]*?)persist-credentials: false/,
      'persist-credentials: true',
      'selection-record: shape',
    ],
    ['no frozen install', SETUP, 'gate.sh install', 'gate.sh typecheck', 'setup: frozen install'],
    [
      'a job conditional on the selection',
      CI,
      '    name: lint\n',
      "    name: lint\n    if: needs.select-targets.outputs.mode == 'full'\n",
      'lint: depends on the shadow selection',
    ],
    [
      'a job that needs the selection',
      CI,
      '    name: test\n',
      '    name: test\n    needs: [select-targets]\n',
      'test: depends on the shadow selection',
    ],
    [
      'a command fed by the selection',
      CI,
      'run: bash scripts/ci/gate.sh test-packages\n',
      "run: bash scripts/ci/gate.sh test-packages\n        env:\n          ONLY: ${{ needs['select-targets'].outputs.packages }}\n",
      'test: depends on the shadow selection',
    ],
    [
      'a gate condition from the selection',
      CI,
      'if: always()\n',
      "if: always() && needs.select-targets.result != 'x'\n",
      'gate: depends on the shadow selection',
    ],
    [
      'selection outputs',
      CI,
      '    name: select-targets\n',
      '    name: select-targets\n    outputs:\n      mode: full\n',
      'publishes outputs',
    ],
    [
      'a job that downloads the selection',
      CI,
      '      - run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"\n',
      `      - uses: actions/download-artifact@${'a'.repeat(40)}\n      - run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"\n`,
      'ci.yml ci-selftest: downloads an artifact',
    ],
    [
      'a selection outside gate',
      CI,
      ', select-targets]',
      ']',
      'select-targets: missing from gate.needs',
    ],
    [
      'a cache written by a pull request',
      CI,
      '      - run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"\n',
      `      - uses: actions/cache@${'a'.repeat(40)}\n      - run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"\n`,
      'writes a cache',
    ],
    [
      'pull_request_target after a merge',
      POST_MERGE,
      '  push:\n',
      '  pull_request_target:\n  push:\n',
      'post-merge.yml: pull_request_target',
    ],
    [
      'a tag pin in the nightly run',
      NIGHTLY,
      /checkout@[0-9a-f]{40}/,
      'checkout@v7',
      'unpinned actions/checkout@v7',
    ],
    [
      'a nightly run that may write',
      NIGHTLY,
      'contents: read',
      'contents: read\n  issues: write',
      'nightly.yml: top-level permissions',
    ],
    ['a secret after a merge', POST_MERGE, "PROMPT: '0'", 'PROMPT: ${{ secrets.T }}', 'secrets'],
    [
      'event data in a nightly command',
      NIGHTLY,
      'run: pnpm run gitleaks:install',
      'run: echo "${{ github.event.repository.name }}"',
      'expression inside run',
    ],
    [
      'a cancellable post-merge run',
      POST_MERGE,
      'cancel-in-progress: false',
      'cancel-in-progress: true',
      'post-merge.yml: concurrency',
    ],
    [
      'post-merge runs that replace each other',
      POST_MERGE,
      'github.run_id',
      'github.ref',
      'post-merge.yml: concurrency',
    ],
    ['post-merge on one branch', POST_MERGE, '[next, main]', '[main]', 'post-merge.yml: triggers'],
    [
      'a nightly run without a schedule',
      NIGHTLY,
      / {2}schedule:\n {4}- cron: .*\n/,
      '',
      'nightly.yml: triggers',
    ],
    [
      'a database job that skips the gate step',
      POST_MERGE,
      'run: bash scripts/ci/db-integration.sh db-leak',
      'run: bash scripts/ci/db-integration.sh --no-gate',
      'db-leak: commands',
    ],
    [
      'no audit at night',
      NIGHTLY,
      'dependency-policy --audit',
      'dependency-policy',
      'supply-chain: commands',
    ],
    ['a partial history scan', NIGHTLY, '--tree --history', '--tree', 'secret-history: commands'],
    [
      'no repeated runs',
      NIGHTLY,
      'db-integration.sh --no-gate test:unstable',
      'db-integration.sh',
      'stability: commands',
    ],
    [
      'a shallow nightly scan',
      NIGHTLY,
      /( {2}secret-history:[\s\S]*?)fetch-depth: 0\n/,
      '',
      'secret-history: history',
    ],
    [
      'escapes measured only on success',
      POST_MERGE,
      'if: failure()',
      'if: success()',
      'tests: step condition',
    ],
    [
      'a skippable nightly job',
      NIGHTLY,
      '    name: db-leak\n',
      '    name: db-leak\n    if: false\n',
      'db-leak: condition',
    ],
    [
      'a job missing from the timing record',
      NIGHTLY,
      'needs: [static, ',
      'needs: [',
      'job-times: needs',
    ],
    [
      'database shards missing from the timing record',
      POST_MERGE,
      'db-leak, db-check, ',
      'db-check, ',
      'job-times: needs',
    ],
    [
      'the mutation shard set for a whole workflow',
      CI,
      "PROMPT: '0'\n",
      "PROMPT: '0'\n  LEAK_MUTATION_SHARD: 1/4\n",
      'ci.yml: names the mutation shard variable',
    ],
    [
      'the mutation shard set for the whole night',
      NIGHTLY,
      "PROMPT: '0'\n",
      "PROMPT: '0'\n  LEAK_MUTATION_SHARD: 1/4\n",
      'nightly.yml: names the mutation shard variable',
    ],
    [
      'the mutation shard in the environment of another job',
      NIGHTLY,
      /( {2}stability:[\s\S]*?)COMPOSE_PROJECT_NAME: aibos-ci\n/,
      'COMPOSE_PROJECT_NAME: aibos-ci\n      LEAK_MUTATION_SHARD: 1/4\n',
      'nightly.yml: names the mutation shard variable',
    ],
    [
      'the mutation shard in the environment of a step',
      CI,
      'run: bash scripts/ci/db-integration.sh db-tests\n',
      'run: bash scripts/ci/db-integration.sh db-tests\n        env:\n          LEAK_MUTATION_SHARD: 1/4\n',
      'ci.yml: names the mutation shard variable',
    ],
    [
      'the mutation shard written for later steps',
      POST_MERGE,
      'run: pnpm exec turbo run build --force',
      'run: echo LEAK_MUTATION_SHARD=1/4 >> "$GITHUB_ENV"',
      'post-merge.yml: names the mutation shard variable',
    ],
    [
      'a push trigger back on the gate',
      CI,
      'unlabeled]\n',
      "unlabeled]\n  push:\n    branches: ['**']\n",
      'triggers',
    ],
    [
      'a task branch push without the secret scan',
      BRANCH_PUSH,
      'run: bash scripts/ci/gate.sh secret-scan',
      "run: 'true'",
      'branch-push.yml secret-scan: commands',
    ],
    [
      'a task branch push that leaves branches out',
      BRANCH_PUSH,
      '[next, main]',
      "[next, main, 'task/**']",
      'branch-push.yml: triggers',
    ],
    [
      'a shallow scan of a task branch',
      BRANCH_PUSH,
      /fetch-depth: 0/,
      'fetch-depth: 1',
      'branch-push.yml secret-scan: history',
    ],
    [
      'a scan of a task branch without the previous head',
      BRANCH_PUSH,
      'BEFORE_SHA: ${{ github.event.before }}',
      "BEFORE_SHA: ''",
      'branch-push.yml secret-scan: env',
    ],
    [
      'a scan of a task branch with another ref',
      BRANCH_PUSH,
      'fetch-depth: 0\n',
      'fetch-depth: 0\n          ref: next\n',
      'branch-push.yml secret-scan: range job shape',
    ],
    [
      'a skippable scan of a task branch',
      BRANCH_PUSH,
      '  secret-scan:\n',
      '  secret-scan:\n    if: false\n',
      'branch-push.yml secret-scan: condition',
    ],
    [
      'a task branch run named gate',
      BRANCH_PUSH,
      'name: secret-scan (branch push)',
      'name: gate',
      'branch-push.yml secret-scan: reuses a required check name',
    ],
    [
      'a task branch job called gate',
      BRANCH_PUSH,
      '  secret-scan:\n',
      '  gate:\n',
      'branch-push.yml gate: reuses a required check name',
    ],
    [
      'a task branch run with a computed name',
      BRANCH_PUSH,
      'name: secret-scan (branch push)',
      "name: ${{ 'gate' }}",
      'branch-push.yml secret-scan: computed name',
    ],
    [
      'a task branch run in the queue of the pull request runs',
      BRANCH_PUSH,
      'group: branch-push-${{ github.run_id }}',
      'group: ci-pull_request-${{ github.ref }}',
      'branch-push.yml: concurrency',
    ],
    [
      'a cancellable task branch run',
      BRANCH_PUSH,
      'cancel-in-progress: false',
      'cancel-in-progress: true',
      'branch-push.yml: concurrency',
    ],
    [
      'no secret scan after a merge',
      POST_MERGE,
      / {2}secret-scan:\n[\s\S]*?gate\.sh secret-scan\n/,
      '',
      'post-merge.yml: nothing runs "secret-scan" after a merge',
    ],
    [
      'no dependency policy after a merge',
      POST_MERGE,
      'gate.sh dependency-policy sbom',
      'gate.sh sbom',
      'post-merge.yml: nothing runs "dependency-policy" after a merge',
    ],
    [
      'no SBOM after a merge',
      POST_MERGE,
      'gate.sh dependency-policy sbom',
      'gate.sh dependency-policy',
      'post-merge.yml: nothing runs "sbom" after a merge',
    ],
    [
      'no test-tamper check after a merge',
      POST_MERGE,
      'run: bash scripts/ci/gate.sh test-tamper',
      "run: 'true'",
      'post-merge.yml: nothing runs "test-tamper" after a merge',
    ],
    [
      'no generated-file boundaries after a merge',
      POST_MERGE,
      'typecheck lint format boundaries',
      'typecheck lint format',
      'post-merge.yml: nothing runs "boundaries" after a merge',
    ],
    [
      'a check of the gate that no run repeats after a merge',
      CI,
      'run: bash scripts/ci/gate.sh typecheck\n',
      'run: bash scripts/ci/gate.sh typecheck\n      - run: node scripts/ci/new-check.ts\n',
      'post-merge.yml: nothing runs "node scripts/ci/new-check.ts" after a merge',
    ],
    [
      'a skippable secret scan after a merge',
      POST_MERGE,
      '  secret-scan:\n',
      '  secret-scan:\n    if: false\n',
      'post-merge.yml: nothing runs "secret-scan" after a merge',
    ],
    [
      'a tamper check after a merge without the previous head',
      POST_MERGE,
      /( {2}test-tamper:[\s\S]*?)BEFORE_SHA: \$\{\{ github\.event\.before \}\}/,
      "BEFORE_SHA: ''",
      'post-merge.yml test-tamper: env',
    ],
    [
      'a shallow tamper check after a merge',
      POST_MERGE,
      /( {2}test-tamper:[\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'post-merge.yml test-tamper: history',
    ],
    [
      'an SBOM that is not uploaded after a merge',
      POST_MERGE,
      'if-no-files-found: error',
      'if-no-files-found: ignore',
      'post-merge.yml supply-chain: range job shape',
    ],
    [
      'a skippable secret scan in the gate',
      CI,
      '    name: secret-scan\n',
      "    name: secret-scan\n    if: github.event_name == 'push'\n",
      'secret-scan: conditional',
    ],
  ])('rejects %s', (_, file, from, to, message) => {
    expect(problems(broken(file, from, to)).join('\n')).toContain(message);
  });

  it.each([BRANCH_PUSH, POST_MERGE, NIGHTLY])('rejects a repository without %s', (file) => {
    const rest = Object.fromEntries(Object.entries(real).filter(([name]) => name !== file));
    expect(problems(rest)).toContain(`${file}: missing`);
  });

  const sources: Files = Object.fromEntries(
    globSync(['scripts/ci/*.{ts,sh}', 'scripts/dev/*', 'package.json'], { cwd: root }).map(
      (file) => [file, readFileSync(join(root, file), 'utf8')],
    ),
  );

  it('has no gate script that reads the selection', () => {
    expect(Object.keys(sources)).toContain('scripts/ci/gate.sh');
    expect(readerProblems(sources)).toEqual([]);
  });

  it.each([
    ['scripts/ci/gate.sh', 'cat dist/selection.json'],
    ['scripts/ci/aggregate-gate.ts', "import './select-targets.ts';"],
    ['package.json', '"test": "node x.ts --selection s"'],
  ])('rejects %s reading the selection', (file, line) => {
    const changed = { ...sources, [file]: `${sources[file] ?? ''}\n${line}\n` };
    expect(readerProblems(changed)).toEqual([`${file}: reads the selection`]);
  });

  const later = (body: string) => ({ ...real, '.github/workflows/later.yml': body });
  const compliant = [
    'on: push',
    'permissions:',
    '  contents: read',
    '  packages: read',
    'jobs:',
    '  scan:',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    `      - uses: actions/checkout@${'a'.repeat(40)}`,
    '      - run: echo scan',
    '',
  ].join('\n');

  it('accepts a later workflow that keeps the per-file rules', () => {
    expect(problems(later(compliant))).toEqual([]);
  });

  it.each([
    ['an unpinned action', `@${'a'.repeat(40)}`, '@v7', 'unpinned'],
    ['pull_request_target', 'on: push', 'on: pull_request_target', 'pull_request_target'],
    ['a write permission', 'packages: read', 'packages: write', 'top-level permissions'],
    ['no permissions block', 'permissions:\n  contents: read\n  packages: read\n', '', 'top-level'],
    ['an expression inside run', 'echo scan', 'echo ${{ github.head_ref }}', 'inside run'],
  ])('rejects a later workflow with %s', (_, from, to, message) => {
    expect(problems(later(compliant.replace(from, () => to))).join('\n')).toContain(message);
  });

  it('rejects a second workflow that publishes a required check name', () => {
    const other = 'permissions:\n  contents: read\njobs:\n  gate:\n    steps: []\n';
    expect(problems({ ...real, '.github/workflows/other.yml': other }).join('\n')).toContain(
      'reuses a required check name',
    );
  });
});
