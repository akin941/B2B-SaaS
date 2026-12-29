/**
 * The selection rules, both ways, on throwaway repositories with a small workspace. The dangerous
 * mistake is a change that is narrowed although it needed the full suite.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ALWAYS_RUN, PATH_RULES, RULE_IDS, WORKSPACE_GLOBS } from '../full-suite-rules.ts';
import { type Selection, withDependents, workspaceAt } from '../select-targets.ts';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

const manifest = (name: string, extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ name, ...extra }, null, 2)}\n`;
const uses = (...names: string[]) => Object.fromEntries(names.map((name) => [name, 'workspace:*']));

/** sample <- crm <- web (a dev dependency); work depends on nothing. */
const WORKSPACE: Record<string, string> = {
  'package.json': manifest('root'),
  'pnpm-workspace.yaml': `packages:\n${WORKSPACE_GLOBS.map((glob) => `  - ${glob}\n`).join('')}`,
  'modules/sample/package.json': manifest('sample'),
  'modules/crm/package.json': manifest('crm', { dependencies: uses('sample') }),
  'modules/work/package.json': manifest('work'),
  'apps/web/package.json': manifest('web', { devDependencies: uses('crm') }),
  'packages/contracts/package.json': manifest('contracts'),
  'packages/contracts/src/index.ts': 'export {};\n'.repeat(5),
};
const ALL = ['contracts', 'crm', 'sample', 'web', 'work'];

const repo = repository();
afterAll(repo.remove);
const BASE = repo.commit(WORKSPACE, 'base');
let branches = 0;

/** A commit on top of the base that holds exactly this change. */
function change(files: Record<string, string | null>, from = BASE): string {
  branches += 1;
  repo.git('checkout', '--quiet', '--force', '-b', `b${String(branches)}`, from);
  return repo.commit(files);
}

function cli(args: string[], env: Record<string, string> = {}) {
  return run(process.execPath, [join(ci, 'select-targets.ts'), ...args], {
    cwd: repo.dir,
    env: { ...NEUTRAL, GITHUB_STEP_SUMMARY: '', ...env },
  });
}

function selection(head: string, args: string[] = [], base = BASE): Selection {
  const result = cli(['--base', base, '--head', head, ...args]);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Selection;
}

const rulesOf = (result: Selection) => [...new Set(result.reasons.map((reason) => reason.rule))];
const x = 'export const x = 1;\n';

describe('full-suite rules', () => {
  /** rule id, a path that must force the full suite, a near-miss that must be narrowed. */
  const table: [string, string, string][] = [
    ['toolchain', 'modules/crm/tsconfig.build.json', 'modules/crm/src/tsconfig.ts'],
    ['toolchain', 'pnpm-lock.yaml', 'modules/crm/src/pnpm-lock.yaml.ts'],
    ['toolchain', '.node-version', 'docs/node-version.md'],
    ['toolchain', 'modules/crm/vitest.db.config.ts', 'modules/crm/src/vitest-helpers.ts'],
    ['toolchain', 'apps/web/eslint.config.js', 'apps/web/src/eslint.ts'],
    ['toolchain', '.dependency-cruiser.cjs', 'apps/web/src/dependency-cruiser.ts'],
    ['toolchain', 'modules/crm/.prettierrc.json', 'modules/crm/src/prettier.ts'],
    ['ci', '.github/workflows/x.yml', 'docs/github/workflows.md'],
    ['ci', 'scripts/ci/new.ts', 'modules/crm/scripts/ci.ts'],
    ['ci', 'apps/web/Dockerfile', 'apps/web/src/docker.ts'],
    ['ci', 'apps/web/compose.test.yaml', 'apps/web/src/compose.ts'],
    ['ci', 'infra/x.tf', 'modules/crm/src/infra/x.ts'],
    ['database', 'modules/crm/migrations/1_x.ts', 'modules/crm/src/migrations.ts'],
    ['database', 'modules/crm/test/x.db.test.ts', 'modules/crm/test/x.test.ts'],
    ['database', 'packages/db/src/x.ts', 'modules/crm/src/db.ts'],
    ['database', 'modules/crm/src/x.sql', 'modules/crm/src/sql.ts'],
    ['security-core', 'packages/authz/src/x.ts', 'apps/web/src/authz.tsx'],
    ['security-core', 'packages/identity/src/x.ts', 'modules/crm/src/identity.ts'],
    ['security-core', 'packages/platform/src/x.ts', 'modules/crm/src/platform.ts'],
    ['security-core', 'packages/organization/src/x.ts', 'modules/crm/src/organization.ts'],
    ['security-core', 'packages/audit/src/x.ts', 'modules/crm/src/audit.ts'],
    ['security-core', 'packages/config/src/x.ts', 'modules/crm/src/config.ts'],
    ['shared-core', 'packages/contracts/src/x.ts', 'modules/crm/src/contracts.ts'],
    ['shared-core', 'packages/testing/src/x.ts', 'modules/crm/src/testing.ts'],
    ['shared-core', 'packages/testing/src/leak-gate/allowlist.ts', 'modules/crm/src/allowlist.ts'],
    ['database', 'packages/testing/test/leak-gate/gate.db.test.ts', 'modules/crm/src/gate.ts'],
    ['shared-core', 'packages/events/src/x.ts', 'modules/crm/src/events.ts'],
    ['registry', 'packages/registry/src/x.ts', 'modules/crm/src/registry.ts'],
    ['registry', 'modules/crm/src/manifest.ts', 'apps/web/src/manifest.ts'],
    ['registry', 'modules/crm/src/index.ts', 'modules/crm/src/sub/index.ts'],
    ['registry', 'modules/crm/src/module-manifest.ts', 'modules/crm/src/view.ts'],
    ['registry', 'modules/crm/src/crm-manifest.ts', 'modules/crm/src/crm-view.ts'],
    ['registry', 'modules/crm/src/crm.manifest.ts', 'modules/crm/src/crm.ts'],
    ['registry', 'modules/crm/src/moduleManifest.ts', 'modules/crm/src/moduleView.ts'],
    ['registry', 'modules/crm/src/sample-manifest.ts', 'modules/crm/src/sample.ts'],
    ['registry', 'modules/crm/manifests/a.ts', 'modules/crm/views/a.ts'],
    ['toolchain', 'modules/crm/turbo.json', 'modules/crm/src/turbo.ts'],
    ['toolchain', 'modules/crm/turbo.jsonc', 'modules/crm/src/turbo.jsonc.ts'],
    ['toolchain', 'modules/crm/jsconfig.json', 'modules/crm/src/jsconfig.ts'],
    ['toolchain', 'apps/web/jsconfig.build.json', 'apps/web/src/config.json'],
    ['toolchain', 'apps/web/.npmrc', 'apps/web/src/npmrc.ts'],
    ['toolchain', 'apps/web/.pnpmfile.cjs', 'apps/web/src/pnpmfile.ts'],
    ['toolchain', 'patches/a.patch', 'apps/web/src/patches/a.ts'],
    ['toolchain', 'package.json', 'apps/web/src/package.ts'],
    ['toolchain', 'pnpm-workspace.yaml', 'apps/web/src/workspace.yaml'],
    ['toolchain', 'apps/web/.eslintrc.json', 'apps/web/src/eslintrc.ts'],
    ['toolchain', 'apps/web/.eslintignore', 'apps/web/src/ignore.ts'],
    ['toolchain', 'apps/web/prettier.config.js', 'apps/web/src/format.ts'],
    ['toolchain', 'apps/web/.prettierignore', 'apps/web/src/prettierignore.ts'],
    ['toolchain', 'apps/web/vitest.workspace.ts', 'apps/web/src/workspace.ts'],
    ['toolchain', 'apps/web/vite.config.ts', 'apps/web/src/vite.ts'],
    ['ci', 'scripts/dev/x', 'apps/web/src/scripts/dev.ts'],
    ['ci', 'apps/web/.dockerignore', 'apps/web/src/dockerignore.ts'],
    ['ci', 'apps/web/web.Dockerfile', 'apps/web/src/web.ts'],
    ['ci', 'apps/web/Containerfile', 'apps/web/src/container.ts'],
    ['ci', 'apps/web/docker-compose.yml', 'apps/web/src/docker-compose.ts'],
    ['critical-path', 'apps/server/src/x.ts', 'apps/web/src/a.tsx'],
    ['critical-path', 'docs/decisions/adr/9.md', 'docs/product/PRD.md'],
    ['package-graph', 'modules/fresh/package.json', 'modules/crm/src/package.ts'],
    ['unknown', 'tools/new/x.ts', 'docs/product/PRD.md'],
    ['unknown', 'modules/loose/x.ts', 'modules/crm/src/x.ts'],
    ['unknown', 'LICENSE', 'README.md'],
    ['unknown', 'Docs/x.ts', 'docs/x.ts'],
  ];

  it('covers every rule id', () => {
    const own = ['label', 'symlink', 'submodule', 'base-without-packages'];
    const covered = new Set([...table.map(([rule]) => rule), ...own]);
    expect([...covered].sort()).toEqual([...RULE_IDS].sort());
  });

  it.each(table)('%s: %s forces full, %s does not', (rule, violating, nearMiss) => {
    const content = violating.endsWith('package.json')
      ? manifest(violating === 'package.json' ? 'root2' : 'fresh')
      : violating === 'pnpm-workspace.yaml'
        ? `# a comment\n${WORKSPACE[violating] ?? ''}`
        : x;
    const full = selection(change({ [violating]: content }));
    expect(full.mode).toBe('full');
    expect(full.reasons).toContainEqual({ path: violating, rule });
    expect(full.selectedPackages).toEqual(expect.arrayContaining(ALL));

    const targeted = selection(change({ [nearMiss]: x }));
    expect(targeted.reasons).toEqual([]);
    expect(targeted.mode).toBe('targeted');
  });

  it('label: ci:full forces full, another label does not', () => {
    const head = change({ 'modules/crm/src/x.ts': x });
    expect(selection(head, ['--label', 'ci:full']).reasons).toEqual([{ path: '', rule: 'label' }]);
    expect(selection(head, ['--label', 'ci:fast', '--label', 'bug']).mode).toBe('targeted');
  });

  it.each<[string, Record<string, unknown>, string, boolean]>([
    ['a new dependency', { dependencies: uses('sample'), devDependencies: { y: '1' } }, 'f', true],
    ['a removed dependency', {}, 'f', true],
    ['a new script only', { dependencies: uses('sample'), scripts: { a: 'b' } }, 'n', false],
  ])('package-graph: %s', (_, extra, __, graph) => {
    const result = selection(change({ 'modules/crm/package.json': manifest('crm', extra) }));
    expect(result.mode).toBe('full'); // every package.json is on the critical list
    expect(rulesOf(result).includes('package-graph')).toBe(graph);
  });

  it('package-graph: a removed package and changed workspace globs', () => {
    const removed = selection(change({ 'modules/work/package.json': null }));
    expect(rulesOf(removed)).toContain('package-graph');
    expect(removed.changedPackages).toEqual(['work']);
    expect(removed.selectedPackages).not.toContain('work');
    const globs = `${WORKSPACE['pnpm-workspace.yaml'] ?? ''}  - tools/*\n`;
    const wider = selection(change({ 'pnpm-workspace.yaml': globs }));
    expect(wider.reasons).toContainEqual({ path: 'pnpm-workspace.yaml', rule: 'package-graph' });
  });

  it('a rename out of a core package into a module is full', () => {
    const from = 'packages/contracts/src/index.ts';
    const head = change({ [from]: null, 'modules/crm/src/moved.ts': 'export {};\n'.repeat(5) });
    expect(repo.git('diff', '--name-status', '-M', BASE, head)).toMatch(/^R100/);
    const result = selection(head);
    expect(result.mode).toBe('full');
    expect(result.reasons).toContainEqual({ path: from, rule: 'shared-core' });
    expect(result.changedPackages).toEqual(['contracts', 'crm']);
  });

  it('a new top-level directory is unknown, also next to a narrow change', () => {
    const result = selection(change({ 'fresh/x.ts': x, 'modules/work/src/x.ts': x }));
    expect(result.mode).toBe('full');
    expect(result.reasons).toEqual([{ path: 'fresh/x.ts', rule: 'unknown' }]);
  });

  it('symlink: any symlink in the change forces full, a file of the same name does not', () => {
    const file = 'modules/crm/src/shared.ts';
    repo.git('checkout', '--quiet', '--force', '-B', 'link', BASE);
    mkdirSync(join(repo.dir, 'modules/crm/src'), { recursive: true });
    symlinkSync('../../work/package.json', join(repo.dir, file));
    const linked = repo.commit({});
    expect(selection(linked).reasons).toEqual([{ path: file, rule: 'symlink' }]);
    // Removing the link is such a change too.
    const removed = change({ [file]: null }, linked);
    expect(selection(removed, [], linked).reasons).toEqual([{ path: file, rule: 'symlink' }]);
    expect(selection(change({ [file]: x })).mode).toBe('targeted');
  });

  it('submodule: a bump is seen although .gitmodules says to ignore it', () => {
    const path = 'modules/crm/vendor';
    const gitlink = (commit: string, from: string, branch: string) => {
      repo.git('checkout', '--quiet', '--force', '-B', branch, from);
      mkdirSync(join(repo.dir, path), { recursive: true });
      repo.git('update-index', '--add', '--cacheinfo', `160000,${commit},${path}`);
      repo.git('commit', '--quiet', '-m', branch);
      return repo.git('rev-parse', 'HEAD');
    };
    const ignore = `[submodule "v"]\n\tpath = ${path}\n\turl = ./v\n\tignore = all\n`;
    const modules = change({ '.gitmodules': ignore });
    const first = gitlink(BASE, modules, 'sub1');
    const bumped = gitlink(modules, first, 'sub2');
    expect(repo.git('diff', '--name-only', first, bumped)).toBe('');
    expect(selection(bumped, [], first).reasons).toEqual([{ path, rule: 'submodule' }]);
  });

  it('a directory replaced by a file that is no package is unknown', () => {
    const result = selection(change({ modules2: x }));
    expect(result.reasons).toEqual([{ path: 'modules2', rule: 'unknown' }]);
  });
});

describe('selected packages', () => {
  it('are the changed package and what depends on it, not an unrelated one', () => {
    const result = selection(change({ 'modules/sample/src/x.ts': x }));
    expect(result).toEqual({
      mode: 'targeted',
      reasons: [],
      changedPackages: ['sample'],
      selectedPackages: ['crm', 'sample', 'web'],
      alwaysRun: ['leak-gate', 'authorization-tests', 'migration-check', 'root-tests'],
    });
  });

  it('are only the changed one for a package nothing depends on', () => {
    const result = selection(change({ 'apps/web/src/a.tsx': x }));
    expect(result.selectedPackages).toEqual(['web']);
  });

  it('are none for a documentation change, and the suites that always run stay', () => {
    const result = selection(change({ 'docs/product/PRD.md': x }));
    expect(result.selectedPackages).toEqual([]);
    expect(result.alwaysRun).toEqual(Object.keys(ALWAYS_RUN));
  });

  it('are those of the change since it left the base, not of what the base did since', () => {
    const base = change({ 'fresh/x.ts': x });
    const result = selection(change({ 'modules/work/src/x.ts': x }), [], base);
    expect(result.selectedPackages).toEqual(['work']);
  });
});

describe('failing closed', () => {
  const head = change({ 'modules/work/src/x.ts': x });

  it.each<[string, string[], Record<string, string>, string]>([
    ['an empty diff', ['--base', BASE, '--head', BASE], {}, 'no changed file'],
    ['a bad base', ['--base', 'nope', '--head', head], {}, 'no such commit'],
    ['a bad head', ['--base', BASE, '--head', 'nope'], {}, 'no such commit'],
    ['no head', ['--base', BASE], {}, 'a base and a head are needed'],
    ['no arguments', [], {}, 'a base and a head are needed'],
    ['an unknown option', ['--only', 'crm'], {}, 'only'],
    [
      'a pull request run without commits',
      ['--ci'],
      { GITHUB_EVENT_NAME: 'pull_request', PR_LABELS: '[]' },
      'a base and a head are needed',
    ],
    [
      'labels that are no list',
      ['--ci'],
      { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: BASE, HEAD_SHA: head, PR_LABELS: '{}' },
      'PR_LABELS',
    ],
    [
      'missing labels',
      ['--ci'],
      { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: BASE, HEAD_SHA: head, PR_LABELS: '' },
      'JSON',
    ],
  ])('%s is an error', (_, args, env, message) => {
    const result = cli(args, env);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(message);
  });

  it.each<[string, string, string]>([
    ['not JSON', '{', 'not valid JSON'],
    ['not an object', '[]', 'not an object'],
    ['without a name', '{}', 'missing or not unique'],
    ['a second package of one name', manifest('crm'), 'missing or not unique'],
    ['a broken dependency block', manifest('work', { dependencies: 'x' }), 'not an object'],
  ])('a package list that is %s is an error', (_, content, message) => {
    const broken = change({ 'modules/work/package.json': content });
    const result = cli(['--base', BASE, '--head', broken]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
    // The same on the base side.
    const repaired = change({ 'modules/work/package.json': manifest('work') }, broken);
    const behind = cli(['--base', broken, '--head', repaired]);
    expect(behind.status).toBe(2);
    expect(behind.stderr).toContain(message);
  });
});

/** The first promotion: the release branch still holds only what was there before the workspace. */
describe('a base without any workspace package', () => {
  const own = repository();
  afterAll(own.remove);
  const before = own.commit({ 'README.md': 'x\n', 'package.json': manifest('root') }, 'documents');
  const head = own.commit(WORKSPACE, 'workspace');

  function on(args: string[], env: Record<string, string> = {}) {
    return run(process.execPath, [join(ci, 'select-targets.ts'), ...args], {
      cwd: own.dir,
      env: { ...NEUTRAL, GITHUB_STEP_SUMMARY: '', ...env },
    });
  }

  /** A commit on `from` that changes exactly this. */
  function commitOn(from: string, files: Record<string, string | null>): string {
    own.git('checkout', '--quiet', '--force', '--detach', from);
    return own.commit(files);
  }

  function full(result: ReturnType<typeof on>): void {
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const json = JSON.parse(result.stdout) as Selection;
    expect(json.mode).toBe('full');
    expect(json.reasons).toContainEqual({ path: '', rule: 'base-without-packages' });
    expect(json.changedPackages).toEqual(ALL);
    expect(json.selectedPackages).toEqual(ALL);
  }

  it('selects everything for the pull request, and says why', () => {
    full(
      on(['--ci'], {
        GITHUB_EVENT_NAME: 'pull_request',
        BASE_SHA: before,
        HEAD_SHA: head,
        PR_LABELS: '[]',
      }),
    );
  });

  it('selects everything for the push of the merge commit', () => {
    const tree = `${head}^{tree}`;
    const merge = own.git('commit-tree', tree, '-p', before, '-p', head, '-m', 'merge');
    full(on(['--base', before, '--head', merge]));
  });

  it('is not said of a base that has one', () => {
    const next = commitOn(head, { 'modules/work/src/x.ts': x });
    const result = on(['--base', head, '--head', next]);
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as Selection).reasons).toEqual([]);
  });

  const work = 'modules/work/package.json';
  it.each<[string, () => [string, string], string]>([
    [
      'a head without packages either',
      () => [before, commitOn(before, { 'a.md': x })],
      'no workspace package',
    ],
    [
      'an unreadable package list at the head',
      () => [before, commitOn(head, { [work]: '{' })],
      'not valid JSON',
    ],
    [
      'a package list that is no object',
      () => [before, commitOn(head, { [work]: '[]' })],
      'not an object',
    ],
    [
      'two packages of one name',
      () => [before, commitOn(head, { [work]: manifest('crm') })],
      'missing or not unique',
    ],
    [
      'an unreadable root manifest at the base',
      () => {
        const broken = commitOn(before, { 'package.json': '{' });
        return [broken, commitOn(broken, WORKSPACE)];
      },
      'not valid JSON',
    ],
    ['an unknown base', () => ['nope', head], 'no such commit'],
    ['an unknown head', () => [before, 'nope'], 'no such commit'],
  ])('%s is still an error', (_, ends, message) => {
    const [base, tip] = ends();
    const result = on(['--base', base, '--head', tip]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(message);
  });
});

describe('in the workflow', () => {
  const head = change({ 'modules/sample/src/x.ts': x });
  const pullRequest = { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: BASE, HEAD_SHA: head };

  it('writes the file and the job summary', () => {
    const summary = join(repo.dir, '.git', 'summary.md');
    const result = cli(['--ci', '--out', '.git/out/selection.json'], {
      ...pullRequest,
      PR_LABELS: '["ci:full"]',
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(result.status).toBe(0);
    const written = readFileSync(join(repo.dir, '.git/out/selection.json'), 'utf8');
    expect(written).toBe(result.stdout);
    expect((JSON.parse(written) as Selection).reasons).toEqual([{ path: '', rule: 'label' }]);
    expect(readFileSync(summary, 'utf8')).toContain('nothing is skipped');
    expect(readFileSync(summary, 'utf8')).toContain(result.stdout.trim());
  });

  it('has nothing to select on a push, and says full', () => {
    repo.git('checkout', '--quiet', '--force', head);
    const result = cli(['--ci'], { GITHUB_EVENT_NAME: 'push' });
    expect(result.status).toBe(0);
    const json = JSON.parse(result.stdout) as Selection;
    expect(json.mode).toBe('full');
    expect(json.reasons).toEqual([{ path: '', rule: 'no-pull-request' }]);
    expect(json.alwaysRun).toContain('leak-gate');
  });
});

describe('this repository', () => {
  const directories = WORKSPACE_GLOBS.flatMap((glob) => {
    const top = glob.replace('/*', '');
    return readdirSync(join(root, top))
      .filter((name) => existsSync(join(root, top, name, 'package.json')))
      .map((name) => `${top}/${name}`);
  });

  /** A new package must be put in one of the two lists on purpose. */
  const FULL = [
    'apps/server',
    'packages/ai-core',
    'packages/audit',
    'packages/authz',
    'packages/config',
    'packages/contracts',
    'packages/db',
    'packages/events',
    'packages/identity',
    'packages/model-gateway',
    'packages/organization',
    'packages/platform',
    'packages/query',
    'packages/registry',
    'packages/testing',
  ];
  const TARGETED = [
    'apps/web',
    'modules/crm',
    'modules/sample',
    'modules/work',
    'packages/ai-ports',
    'poc/common',
    'poc/runtime-a',
    'poc/runtime-d1',
  ];

  const ruled = (path: string) =>
    PATH_RULES.some((rule) => rule.patterns.some((pattern) => pattern.test(path))) ||
    run(process.execPath, [join(ci, 'classify-critical.ts')], { input: path }).stdout.includes(
      '"critical":true',
    );

  it('has every package either under a rule or in the targeted list', () => {
    expect(directories.sort()).toEqual([...FULL, ...TARGETED].sort());
  });

  it.each(FULL)('%s is under a rule', (directory) => {
    expect(ruled(`${directory}/src/x.ts`)).toBe(true);
  });

  it.each(TARGETED)('%s is narrowed', (directory) => {
    expect(ruled(`${directory}/src/x.ts`)).toBe(false);
  });

  interface Listed {
    name: string;
    path: string;
    dependencies?: Record<string, { version: string }>;
    devDependencies?: Record<string, { version: string }>;
    optionalDependencies?: Record<string, { version: string }>;
  }

  /** From what pnpm links under `dir`: package name -> it and everything that depends on it. */
  function pnpmDependents(dir: string): Map<string, string[]> {
    const output = run('pnpm', ['list', '-r', '--json', '--depth', '0'], { cwd: dir });
    expect(output.status, output.stdout + output.stderr).toBe(0);
    const packages = (JSON.parse(output.stdout) as Listed[]).filter(
      (entry) => entry.path !== realpathSync(dir),
    );
    const links = new Map(
      packages.map((entry) => [
        entry.name,
        Object.entries({
          ...entry.dependencies,
          ...entry.devDependencies,
          ...entry.optionalDependencies,
        })
          .filter(([, { version }]) => version.startsWith('link:'))
          .map(([name]) => name),
      ]),
    );
    const reaches = (from: string, to: string): boolean =>
      from === to || (links.get(from) ?? []).some((next) => reaches(next, to));
    const names = packages.map((entry) => entry.name);
    return new Map(
      names.map((name) => [name, names.filter((other) => reaches(other, name)).sort()]),
    );
  }

  it('has, in the graph of the selector, the dependents pnpm reports', () => {
    const listed = pnpmDependents(root);
    // pnpm reads the working tree: give the selector the same, as a commit of no branch.
    // The command prints nothing for a clean tree, and fails in the middle of a merge.
    const stash = run('git', ['stash', 'create'], { env: NEUTRAL });
    const graph = workspaceAt((stash.status === 0 && stash.stdout.trim()) || 'HEAD');
    expect([...graph.values()].map((p) => p.name).sort()).toEqual([...listed.keys()].sort());
    expect([...graph.keys()].sort()).toEqual([...directories].sort());
    for (const [name, dependents] of listed) {
      expect([...withDependents(new Set([name]), [graph])].sort()).toEqual(dependents);
    }
  });

  /**
   * What pnpm's own dependents filter selects for `name`, from the manifests alone: nothing is
   * installed and nothing is fetched, so the result does not depend on the machine. The empty
   * cache and store make a need for either fail here as it would on a fresh runner.
   */
  function pnpmFiltered(dir: string, name: string): string[] {
    const output = run(
      'pnpm',
      [
        // packageManager would otherwise make pnpm look itself up in the registry.
        '--pm-on-fail=ignore',
        `--filter=...${name}`,
        'list',
        '--depth=-1',
        '--json',
        '--offline',
        `--cache-dir=${join(dir, '.git/empty-cache')}`,
        `--store-dir=${join(dir, '.git/empty-store')}`,
      ],
      { cwd: dir },
    );
    expect(output.status, output.stdout + output.stderr).toBe(0);
    return (JSON.parse(output.stdout) as Listed[]).map((entry) => entry.name).sort();
  }

  // This repository has few edges between its packages, so the comparison is also made on a
  // workspace with edges through several dependency fields.
  it('selects the dependents pnpm reports for a workspace with edges', () => {
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      packageManager: string;
    };
    const local = (name: string, extra: Record<string, unknown> = {}) =>
      manifest(name, { version: '0.0.0', ...extra });
    const own = repository();
    try {
      const base = own.commit({
        'package.json': local('root', { packageManager }),
        'pnpm-workspace.yaml': WORKSPACE['pnpm-workspace.yaml'] ?? '',
        'modules/sample/package.json': local('sample'),
        'modules/crm/package.json': local('crm', { dependencies: uses('sample') }),
        'modules/work/package.json': local('work', { optionalDependencies: uses('crm') }),
        'apps/web/package.json': local('web', { devDependencies: uses('work') }),
        'packages/contracts/package.json': local('contracts'),
      });
      const expected = {
        'modules/sample': ['crm', 'sample', 'web', 'work'],
        'modules/crm': ['crm', 'web', 'work'],
        'modules/work': ['web', 'work'],
        'apps/web': ['web'],
      };
      for (const [directory, dependents] of Object.entries(expected)) {
        const name = directory.split('/')[1] ?? '';
        expect(pnpmFiltered(own.dir, name)).toEqual(dependents);
        own.git('checkout', '--quiet', '--force', base);
        const head = own.commit({ [`${directory}/src/x.ts`]: 'export {};\n' });
        const result = run(
          process.execPath,
          [join(ci, 'select-targets.ts'), '--base', base, '--head', head],
          { cwd: own.dir, env: { ...NEUTRAL, GITHUB_STEP_SUMMARY: '' } },
        );
        expect(result.status, result.stderr).toBe(0);
        const selection = JSON.parse(result.stdout) as Selection;
        expect(selection.mode, directory).toBe('targeted');
        expect(selection.selectedPackages).toEqual(dependents);
      }
    } finally {
      own.remove();
    }
  }, 60_000);
});
