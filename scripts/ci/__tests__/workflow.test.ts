/**
 * Structure of the workflows. `problems` lists every broken rule; the real files must have none,
 * and each rule is shown to fire on a deliberately broken copy.
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { root } from './helpers.ts';

interface Step {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  name?: string;
  needs?: string[];
  if?: string;
  uses?: string;
  permissions?: Record<string, string> | string;
  steps?: Step[];
  env?: Record<string, string>;
}
interface Workflow {
  concurrency?: unknown;
  on: Record<string, { types?: string[]; branches?: string[] } | null>;
  permissions?: Record<string, string> | string;
  jobs: Record<string, Job>;
}
type Files = Record<string, string>;

const CI = '.github/workflows/ci.yml';
const SETUP = '.github/actions/setup/action.yml';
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
};
/** Jobs that compare commits: they need the history and the two ends of the pull request. */
const COMPARING = ['test-tamper', 'secret-scan', 'supply-chain'];
const ENDS = {
  BASE_SHA: '${{ github.event.pull_request.base.sha }}',
  HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
};
const COMPARED: Record<string, Record<string, string>> = {
  'test-tamper': { ...ENDS, BEFORE_SHA: '${{ github.event.before }}' },
  'secret-scan': { ...ENDS, BEFORE_SHA: '${{ github.event.before }}' },
  'supply-chain': ENDS,
};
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
    if (/\bsecrets\b/.test(text)) found.push(`${file}: secrets`);
    const doc = parse(text) as Workflow & { runs?: { steps: Step[] } };
    if (doc.runs) {
      stepsOf.push([file, doc.runs.steps]);
      continue;
    }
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
  for (const [id, job] of Object.entries(ci.jobs)) {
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
    expect(Object.keys(real)).toEqual(expect.arrayContaining([SETUP, CI]));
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
      'boundaries, test, ',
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
      ', test-tamper]',
      ']',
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
    ['no frozen install', SETUP, 'gate.sh install', 'gate.sh typecheck', 'setup: frozen install'],
  ])('rejects %s', (_, file, from, to, message) => {
    expect(problems(broken(file, from, to)).join('\n')).toContain(message);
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
