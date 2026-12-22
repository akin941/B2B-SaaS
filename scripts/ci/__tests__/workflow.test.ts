/**
 * Structure of the workflows. `problems` lists every broken rule; the real files must have none,
 * and each rule is shown to fire on a deliberately broken copy.
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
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
  test: 'bash scripts/ci/gate.sh test',
  'ci-selftest': 'pnpm run test:root',
  'test-tamper': 'bash scripts/ci/gate.sh test-tamper',
  'secret-scan': 'bash scripts/ci/gate.sh secret-scan',
  'supply-chain': 'bash scripts/ci/gate.sh dependency-policy sbom',
  'db-integration': 'bash scripts/ci/db-integration.sh',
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
  needs: ['typecheck', 'lint', 'boundaries', 'test', 'ci-selftest', 'db-integration'],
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
    .filter(([, text]) =>
      /select-targets|selection\.json|selection-record\.(ts|json)|--selection\b/.test(text),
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
// The gate's `db` step is the one list of what a database job runs.
const database = (base: string): Expected => ({
  runs: ['bash scripts/ci/db-integration.sh'],
  env: { COMPOSE_PROJECT_NAME: 'aibos-ci', DB_CHECK_BASE: base },
  history: true,
});
const TIERS: Record<string, { on: unknown; group: string; jobs: Record<string, Expected> }> = {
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
      database: database('${{ github.event.before }}'),
      'job-times': { runs: [JOB_TIMES], needs: ['static', 'tests', 'database'] },
    },
  },
  [NIGHTLY]: {
    on: { schedule: [{ cron: '17 2 * * *' }], workflow_dispatch: null },
    group: 'nightly-${{ github.run_id }}',
    jobs: {
      static: STATIC,
      database: database('HEAD~1'),
      stability: {
        runs: [
          'bash scripts/ci/db-integration.sh --no-gate test:unstable',
          ESCAPE('HEAD~1', 'HEAD'),
        ],
        env: { COMPOSE_PROJECT_NAME: 'aibos-ci' },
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
        needs: ['static', 'database', 'stability', 'supply-chain', 'secret-history'],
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
    const doc = parse(text) as Workflow & { runs?: { steps: Step[] } };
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
    push: { branches: ['**'] },
  });
  if (triggers !== expected) found.push('triggers');

  // A push run that is cancelled or replaced in the queue is a commit nobody scanned.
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

  const database = ci.jobs['db-integration'];
  // The migration check needs the history, and the teardown deletes only a -ci project.
  if (database?.steps?.[0]?.with?.['fetch-depth'] !== 0) found.push('db-integration: history');
  if (!database?.env?.['COMPOSE_PROJECT_NAME']?.endsWith('-ci')) {
    found.push('db-integration: project name');
  }

  if (database?.env?.['DB_CHECK_BASE'] !== DB_CHECK_BASE) found.push('db-integration: base');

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
    expect(Object.keys(real)).toEqual(expect.arrayContaining([SETUP, CI, POST_MERGE, NIGHTLY]));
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
      '  push:\n',
      '  pull_request_target:\n  push:\n',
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
      'run: pnpm run test:root',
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
    ['a hollow job', CI, 'run: bash scripts/ci/gate.sh test', "run: 'true'", 'test: command'],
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
      'a shallow database checkout',
      CI,
      /(?<=\n {2}db-integration:[\s\S]*?)fetch-depth: 0/,
      'fetch-depth: 1',
      'db-integration: history',
    ],
    [
      'a database check against its own commit',
      CI,
      /DB_CHECK_BASE: .*/,
      'DB_CHECK_BASE: HEAD',
      'db-integration: base',
    ],
    [
      'a push to next compared with itself',
      CI,
      'github.event.before ||',
      'github.sha ||',
      'db-integration: base',
    ],
    [
      'a database job on a developer project',
      CI,
      'aibos-ci',
      'aibos',
      'db-integration: project name',
    ],
    [
      'a database job that checks nothing',
      CI,
      'run: bash scripts/ci/db-integration.sh',
      "run: 'true'",
      'db-integration: command',
    ],
    [
      'a database job dropped from gate.needs',
      CI,
      ', db-integration, ',
      ', ',
      'db-integration: missing from gate.needs',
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
      'run: pnpm run test:root',
      'run: node scripts/ci/select-targets.ts --ci >> "$GITHUB_OUTPUT"',
      'ci-selftest: hands the selection on',
    ],
    [
      'a selection handed on through the environment',
      CI,
      'run: pnpm run test:root',
      'run: cat dist/selection.json >> "$GITHUB_ENV"',
      'ci-selftest: hands the selection on',
    ],
    [
      'another job that runs the selection',
      CI,
      'run: pnpm run test:root',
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
      'db-integration, test-tamper, select-targets]',
      'db-integration, test-tamper, select-targets, selection-record]',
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
      'run: bash scripts/ci/gate.sh test\n',
      "run: bash scripts/ci/gate.sh test\n        env:\n          ONLY: ${{ needs['select-targets'].outputs.packages }}\n",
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
      '      - run: pnpm run test:root\n',
      `      - uses: actions/download-artifact@${'a'.repeat(40)}\n      - run: pnpm run test:root\n`,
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
      '      - run: pnpm run test:root\n',
      `      - uses: actions/cache@${'a'.repeat(40)}\n      - run: pnpm run test:root\n`,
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
      'run: bash scripts/ci/db-integration.sh',
      'run: bash scripts/ci/db-integration.sh --no-gate',
      'database: commands',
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
      '    name: database\n',
      '    name: database\n    if: false\n',
      'database: condition',
    ],
    [
      'a job missing from the timing record',
      NIGHTLY,
      'needs: [static, ',
      'needs: [',
      'job-times: needs',
    ],
  ])('rejects %s', (_, file, from, to, message) => {
    expect(problems(broken(file, from, to)).join('\n')).toContain(message);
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
