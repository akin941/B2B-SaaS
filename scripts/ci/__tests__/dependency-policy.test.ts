/**
 * Runs the real dependency-policy.ts on a throwaway workspace whose `pnpm` answers from recorded
 * JSON, and on the real repository with the real pnpm.
 */
import { readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';
import { type Answers, stubPnpm } from './stub-pnpm.ts';

const stub = stubPnpm();
let made: ReturnType<typeof repository>;
const all: ReturnType<typeof repository>[] = [];
afterAll(() => {
  stub.remove();
  for (const each of all) each.remove();
});

const INTEGRITY = `sha512-${'A'.repeat(86)}==`;
const SETTINGS = [
  'packages:',
  '  - apps/*',
  'saveExact: true',
  'minimumReleaseAge: 4320',
  'minimumReleaseAgeStrict: true',
  'strictDepBuilds: true',
  'blockExoticSubdeps: true',
  'trustPolicy: no-downgrade',
  'verifyDepsBeforeRun: error',
  'allowBuilds: {}',
  // What the gate has on its closed list of removals.
  'overrides:',
  "  'better-auth>vitest': '-'",
  "  'better-auth>pg': '-'",
  "  'better-auth>react': '-'",
  "  'better-auth>react-dom': '-'",
  '',
].join('\n');
const CONFIG = {
  saveExact: true,
  minimumReleaseAge: 4320,
  minimumReleaseAgeStrict: true,
  strictDepBuilds: true,
  blockExoticSubdeps: true,
  trustPolicy: 'no-downgrade',
  // What pnpm reports inside a script, whatever the file says.
  verifyDepsBeforeRun: false,
  allowBuilds: {},
  registry: 'https://registry.npmjs.org/',
  registries: {},
};
const LOCK = [
  "lockfileVersion: '9.0'",
  'importers:',
  '  .:',
  '    devDependencies:',
  '      left:',
  '        specifier: 1.0.0',
  '        version: 1.0.0',
  '  apps/server:',
  '    dependencies:',
  "      '@x/app':",
  '        specifier: workspace:*',
  '        version: link:../web',
  '  apps/web: {}',
  'packages:',
  '  left@1.0.0:',
  `    resolution: {integrity: ${INTEGRITY}}`,
  '  lightning@1.0.0:',
  `    resolution: {integrity: ${INTEGRITY}}`,
  '  better-auth@1.0.0:',
  `    resolution: {integrity: ${INTEGRITY}}`,
  '',
].join('\n');
/** What `pnpm licenses list` reports: `name` under `license`, the other locked packages as MIT. */
const list = (license: string, name: string) => {
  const others = ['left', 'lightning', 'better-auth'].filter((other) => other !== name);
  const listed: Record<string, { name: string; versions: string[] }[]> = {
    MIT: others.map((other) => ({ name: other, versions: ['1.0.0'] })),
  };
  (listed[license] ??= []).push({ name, versions: ['1.0.0'] });
  return listed;
};
const CLEAN = { advisories: {}, metadata: { vulnerabilities: { high: 0, critical: 0 } } };
const SECRET = ['s3cr', 'etValue'].join('');
const credentialUrl = ['git+https', '://user:', SECRET, '@example.invalid/left.git'].join('');
const soon = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** What the registry says of the package whose optional peers are removed. */
const LIBRARY = {
  name: 'better-auth',
  dependencies: { left: '^1.0.0' },
  peerDependencies: { vitest: '^5.0.0', pg: '^8.0.0', react: '^19.0.0', 'react-dom': '^19.0.0' },
  peerDependenciesMeta: {
    vitest: { optional: true },
    pg: { optional: true },
    react: { optional: true },
    'react-dom': { optional: true },
  },
};
const GOOD: Answers = {
  config: CONFIG,
  licenses: list('MIT', 'left'),
  audit: CLEAN,
  peers: { 'better-auth@1.0.0': LIBRARY },
};

const ROOT_MANIFEST = { name: 'root', private: true, devDependencies: { left: '1.0.0' } };
const manifest = (content: object): string => JSON.stringify(content);

const FILES: Record<string, string> = {
  'package.json': manifest(ROOT_MANIFEST),
  'apps/server/package.json': manifest({
    name: '@x/server',
    dependencies: { '@x/app': 'workspace:*' },
  }),
  'apps/web/package.json': manifest({ name: '@x/app' }),
  'pnpm-workspace.yaml': SETTINGS,
  'pnpm-lock.yaml': LOCK,
  'scripts/ci/license-allowlist.json': manifest({ licenses: ['MIT', 'ISC'], exceptions: [] }),
  'scripts/ci/audit-exceptions.txt': '# none\n',
};

let base: string;
beforeEach(() => {
  made = repository();
  all.push(made);
  base = made.commit(FILES, 'chore(deps): fixture');
});

function policy(files: Record<string, string> = {}, answers: Partial<Answers> = {}, args = ['']) {
  for (const [file, content] of Object.entries(files)) made.write(file, content);
  stub.answer({ ...GOOD, ...answers });
  const extra = args.filter(Boolean);
  const result = run(
    'node',
    [join(ci, 'dependency-policy.ts'), '--base', base, '--head', 'HEAD', ...extra],
    { cwd: made.dir, env: { ...NEUTRAL, PATH: stub.path } },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function red(result: { status: number | null; output: string }, message: string): void {
  expect(result.output).toContain(message);
  expect(result.output).not.toContain('dependency-policy: PASSED');
  expect(result.status).toBe(1);
}

describe('dependency policy', () => {
  it('passes the clean workspace and says that the audit did not run', () => {
    const { status, output } = policy();
    expect(output).toContain('dependency-policy: audit NOT RUN');
    expect(output).toContain('dependency-policy: PASSED');
    expect(status).toBe(0);
    expect(stub.calls()).not.toContain('audit --json');
    expect(stub.calls()).toContain('install --frozen-lockfile --lockfile-only --ignore-scripts');
  });

  it.each([
    ['a caret range', '^1.0.0'],
    ['a tilde range', '~1.0.0'],
    ['a star', '*'],
    ['a tag', 'latest'],
    ['a git source', 'git+https://example.invalid/left.git'],
    ['a GitHub shorthand', 'someone/left'],
    ['a tarball URL', 'https://example.invalid/left.tgz'],
    ['a file source', 'file:../left'],
    ['an alias', 'npm:other@1.0.0'],
    ['a partial version', '1.0'],
  ])('rejects %s', (_, specifier) => {
    const changed = { ...ROOT_MANIFEST, devDependencies: { left: specifier } };
    red(policy({ 'package.json': manifest(changed) }), 'is not an exact version');
  });

  it('rejects a workspace dependency that is not workspace:*', () => {
    const changed = { name: '@x/server', dependencies: { '@x/app': '0.0.0' } };
    red(policy({ 'apps/server/package.json': manifest(changed) }), 'must be "workspace:*"');
  });

  it.each(['pnpm', 'resolutions', 'overrides'])('rejects "%s" in a manifest', (field) => {
    const changed = { ...ROOT_MANIFEST, [field]: {} };
    red(policy({ 'package.json': manifest(changed) }), `"${field}" is not allowed`);
  });

  it('rejects a lockfile out of sync', () => {
    red(policy({}, { installStatus: 1 }), 'not in sync with the manifests');
  });

  const integrity = `  left@1.0.0:\n    resolution: {integrity: ${INTEGRITY}}`;
  it.each([
    ['a missing integrity hash', '  left@1.0.0:\n    resolution: {}', 'no sha512 integrity'],
    ['a sha1 hash', '  left@1.0.0:\n    resolution: {integrity: sha1-AAAA}', 'no sha512 integrity'],
    [
      'a tarball elsewhere',
      `  left@1.0.0:\n    resolution: {integrity: ${INTEGRITY}, tarball: 'https://example.invalid/l.tgz'}`,
      'does not come from the npm registry',
    ],
    [
      'a git resolution',
      '  left@1.0.0:\n    resolution: {type: git, repo: x, commit: y}',
      'does not come from the npm registry',
    ],
    [
      'a git key',
      `  left@https://example.invalid/l.git:\n    resolution: {integrity: ${INTEGRITY}}`,
      'does not come from the npm registry',
    ],
  ])('rejects %s in the lockfile', (_, entry, message) => {
    red(policy({ 'pnpm-lock.yaml': LOCK.replace(integrity, entry) }), message);
  });

  it('rejects a problem in the first document of the lockfile too', () => {
    const first = 'packages:\n  pm@1.0.0:\n    resolution: {}\n---\n';
    red(policy({ 'pnpm-lock.yaml': `---\n${first}${LOCK}` }), 'pm@1.0.0 has no sha512');
  });

  it('rejects an importer that links a directory outside the workspace', () => {
    const lock = LOCK.replace('version: 1.0.0\n  apps', 'version: file:../left\n  apps');
    red(policy({ 'pnpm-lock.yaml': lock }), '. devDependencies left does not come from');
  });

  it.each([
    ['a shorter release age', 'minimumReleaseAge: 4320', 'minimumReleaseAge: 60'],
    ['no release age', 'minimumReleaseAge: 4320\n', ''],
    ['a lenient release age', 'minimumReleaseAgeStrict: true', 'minimumReleaseAgeStrict: false'],
    ['ranges on save', 'saveExact: true', 'saveExact: false'],
    ['unchecked builds', 'strictDepBuilds: true', 'strictDepBuilds: false'],
    ['exotic subdependencies', 'blockExoticSubdeps: true', 'blockExoticSubdeps: false'],
    ['silent installs', 'verifyDepsBeforeRun: error', 'verifyDepsBeforeRun: install'],
    ['no trust policy', 'trustPolicy: no-downgrade', 'trustPolicy: off'],
    ['an age exclusion', 'allowBuilds', 'minimumReleaseAgeExclude: [left]\nallowBuilds'],
    ['a trust exclusion', 'allowBuilds', 'trustPolicyExclude: [left]\nallowBuilds'],
    ['all builds', 'allowBuilds', 'dangerouslyAllowAllBuilds: true\nallowBuilds'],
    ['ignored advisories', 'allowBuilds', 'auditConfig: {ignoreGhsas: [x]}\nallowBuilds'],
    ['another registry', 'allowBuilds', 'registry: https://example.invalid/\nallowBuilds'],
    ['a build without a reason', 'allowBuilds: {}', 'allowBuilds:\n  left: true'],
    [
      'a second build without its own reason',
      'allowBuilds: {}',
      'allowBuilds:\n  # needs it\n  left: true\n  lightning: true',
    ],
  ])('rejects %s', (_, from, to) => {
    expect(SETTINGS).toContain(from);
    red(policy({ 'pnpm-workspace.yaml': SETTINGS.replace(from, to) }), 'settings:');
  });

  it('accepts a build with a reason comment', () => {
    const settings = SETTINGS.replace(
      'allowBuilds: {}',
      'allowBuilds:\n  # compiles its binding\n  left: true\n  lightning: false # not needed',
    );
    const config = { ...CONFIG, allowBuilds: { left: true, lightning: false } };
    expect(policy({ 'pnpm-workspace.yaml': settings }, { config }).status).toBe(0);
  });

  it.each([
    ['a release age from elsewhere', { minimumReleaseAge: 0 }],
    ['a registry from elsewhere', { registry: 'https://example.invalid/' }],
    ['a build allowed from elsewhere', { allowBuilds: { left: true } }],
    ['an exclusion from elsewhere', { minimumReleaseAgeExclude: ['left'] }],
  ])('rejects %s, seen in the effective configuration', (_, change) => {
    red(policy({}, { config: { ...CONFIG, ...change } }), 'settings:');
  });

  it('rejects a weakening environment variable', () => {
    for (const [file, content] of Object.entries(FILES)) made.write(file, content);
    stub.answer(GOOD);
    const result = run('node', [join(ci, 'dependency-policy.ts')], {
      cwd: made.dir,
      env: { ...NEUTRAL, PATH: stub.path, pnpm_config_minimum_release_age: '0' },
    });
    expect(result.stderr).toContain('environment: these variables override');
    expect(result.status).toBe(1);
  });

  it.each([
    ['a registry in .npmrc', '.npmrc', 'registry=https://example.invalid/\n'],
    ['a scoped registry in .npmrc', 'apps/web/.npmrc', '@x:registry=https://example.invalid/\n'],
    ['a release age in .npmrc', '.npmrc', 'minimum-release-age=0\n'],
    ['a pnpmfile', '.pnpmfile.cjs', 'module.exports = {};\n'],
  ])('rejects %s', (_, file, content) => {
    red(policy({ [file]: content }), 'settings:');
  });

  const allowlist = (content: object): Record<string, string> => ({
    'scripts/ci/license-allowlist.json': manifest({ licenses: ['MIT', 'ISC'], ...content }),
  });

  it.each([
    ['a GPL package', 'GPL-3.0-only'],
    ['an unknown licence', 'Unknown'],
    ['a licence file reference', 'SEE LICENSE IN LICENSE.txt'],
    ['a GPL half of an AND', 'MIT AND GPL-3.0-only'],
    ['a nested expression', '(MIT OR GPL-3.0-only) AND ISC'],
    ['a missing licence', ''],
  ])('rejects %s', (_, license) => {
    red(policy({}, { licenses: list(license, 'left') }), 'is not allowed');
  });

  it.each(['(MIT OR GPL-3.0-only)', 'MIT AND ISC'])('accepts %s', (license) => {
    expect(policy({}, { licenses: list(license, 'left') }).status).toBe(0);
  });

  it('rejects a list that lacks a declared dependency', () => {
    red(policy({}, { licenses: {} }), 'left of package.json is not in the installed list');
  });

  const exception = {
    name: 'lightning',
    version: '1.0.0',
    license: 'MPL-2.0',
    reason: 'tooling',
    devOnly: true,
  };
  const licenses = list('MPL-2.0', 'lightning');

  it('accepts a named exception for a development package', () => {
    expect(policy(allowlist({ exceptions: [exception] }), { licenses }).status).toBe(0);
  });

  it.each([
    ['another version', { version: '2.0.0' }, 'lightning@1.0.0: MPL-2.0 is not allowed'],
    ['another licence', { license: 'MPL-1.1' }, 'lightning@1.0.0: MPL-2.0 is not allowed'],
    ['no reason', { reason: '' }, 'lightning@1.0.0: MPL-2.0 is not allowed'],
    ['no devOnly mark on MPL', { devOnly: false }, 'must be devOnly'],
  ])('rejects an exception with %s', (_, change, message) => {
    const changed = allowlist({ exceptions: [{ ...exception, ...change }] });
    red(policy(changed, { licenses }), message);
  });

  it('rejects a development-only package that ships', () => {
    const result = policy(allowlist({ exceptions: [exception] }), {
      licenses,
      licensesProd: { 'MPL-2.0': [{ name: 'lightning', versions: ['1.0.0'] }] },
    });
    red(result, 'is marked devOnly but is a production dependency');
  });

  it('rejects a stale exception', () => {
    const stale = { ...exception, name: 'gone' };
    red(policy(allowlist({ exceptions: [stale] })), 'stale exception: gone@1.0.0');
  });

  // An exception for one package under a licence that is off the list opens nothing else.
  const single = { name: 'left', version: '1.0.0', license: 'Unlicense', reason: 'the owner' };

  it('accepts the one package that an exception names', () => {
    const excepted = allowlist({ exceptions: [single] });
    expect(policy(excepted, { licenses: list('Unlicense', 'left') }).status).toBe(0);
  });

  it.each([
    ['another package', 'lightning', [single], 'lightning@1.0.0: Unlicense is not allowed'],
    [
      'another version of that package',
      'left',
      [{ ...single, version: '2.0.0' }],
      'left@1.0.0: Unlicense is not allowed',
    ],
  ])('still rejects %s under the same licence', (_, name, exceptions, message) => {
    red(policy(allowlist({ exceptions }), { licenses: list('Unlicense', name) }), message);
  });
});

/** The shape of a real `pnpm audit --json` report. */
const report = (severity: string, id = 'GHSA-aaaa-bbbb-cccc') => ({
  advisories: {
    '1097678': {
      module_name: 'left',
      severity,
      github_advisory_id: id,
      vulnerable_versions: '<2.0.0',
    },
  },
  metadata: { vulnerabilities: { high: 0, critical: 0, [severity]: 1 } },
});

describe('dependency policy: audit', () => {
  const bump = {
    'package.json': manifest({ ...ROOT_MANIFEST, description: 'changed' }),
  };
  const excepted = (date: string): Record<string, string> => ({
    'scripts/ci/audit-exceptions.txt': `GHSA-aaaa-bbbb-cccc ${date} no fix yet\n`,
  });

  it.each(['high', 'critical'])('rejects a %s advisory when a manifest changed', (severity) => {
    const result = policy(bump, { audit: report(severity), auditStatus: 1 });
    expect(result.output).toContain('audit runs (package.json changed)');
    red(result, `${severity} GHSA-aaaa-bbbb-cccc in left`);
  });

  it.each(['low', 'moderate'])('passes a %s advisory', (severity) => {
    expect(policy(bump, { audit: report(severity), auditStatus: 1 }).status).toBe(0);
  });

  it('does not run for an unrelated change, whatever the registry holds', () => {
    const result = policy({ 'a.txt': 'x\n' }, { audit: report('critical'), auditStatus: 1 });
    expect(result.output).toContain('audit NOT RUN');
    expect(result.status).toBe(0);
  });

  it('runs for a committed lockfile change and on request', () => {
    made.commit({ 'pnpm-lock.yaml': `${LOCK}\n` }, 'chore(deps): bump');
    const audit = report('high');
    red(policy({}, { audit, auditStatus: 1 }), 'high GHSA');
    base = made.git('rev-parse', 'HEAD');
    red(policy({}, { audit, auditStatus: 1 }, ['--audit']), 'high GHSA');
  });

  it.each([
    ['an unreachable registry', { error: { code: 'ERR_PNPM_AUDIT_BAD_RESPONSE' } }, 1],
    ['no output', '', 1],
    ['an unexpected exit code', CLEAN, 2],
    ['a failure reported as success', { error: {} }, 0],
  ])('is red on %s', (_, audit, auditStatus) => {
    red(policy(bump, { audit, auditStatus }), 'no audit report from the registry');
  });

  it('rejects counts that no advisory explains', () => {
    const audit = { advisories: {}, metadata: { vulnerabilities: { high: 1, critical: 0 } } };
    red(policy(bump, { audit, auditStatus: 1 }), 'lists none');
  });

  it('accepts an exception until its expiry date', () => {
    const result = policy(
      { ...bump, ...excepted(soon(89)) },
      { audit: report('critical'), auditStatus: 1 },
    );
    expect(result.status).toBe(0);
  });

  it('rejects an expired exception', () => {
    const result = policy(
      { ...bump, ...excepted('2000-01-01') },
      { audit: report('critical'), auditStatus: 1 },
    );
    red(result, 'the exception for GHSA-aaaa-bbbb-cccc expired on 2000-01-01');
  });

  it.each(['GHSA-aaaa-bbbb-cccc', 'GHSA-aaaa-bbbb-cccc 2999-01-01', 'all 2999-01-01 reason'])(
    'rejects the exception line "%s"',
    (line) => {
      red(policy({ ...bump, 'scripts/ci/audit-exceptions.txt': `${line}\n` }), 'exception is not');
    },
  );
});

describe('dependency policy: dependency commits', () => {
  it('reports them and marks those that are not chore(deps)', () => {
    made.commit({ 'a.txt': 'x\n' }, 'feat: unrelated');
    made.commit(
      { 'package.json': manifest({ ...ROOT_MANIFEST, scripts: { a: 'b' } }) },
      'feat: script only',
    );
    made.commit({ 'pnpm-lock.yaml': `${LOCK}\n` }, 'chore(deps): lock');
    made.commit(
      { 'package.json': manifest({ ...ROOT_MANIFEST, devDependencies: { left: '1.0.1' } }) },
      'feat: sneaks a bump in',
    );
    const { output } = policy();
    expect(output).toContain('"chore(deps): lock"\n');
    expect(output).toContain('"feat: sneaks a bump in"  <- not a chore(deps) commit');
    expect(output).not.toContain('unrelated');
    expect(output).not.toContain('script only');
  });
});

describe('dependency policy: the real repository', () => {
  it(
    'passes with the real pnpm (only the audit answers from a recording)',
    { timeout: 120_000 },
    () => {
      const real = run('bash', ['-c', 'command -v pnpm']).stdout.trim();
      const wrapper = repository();
      all.push(wrapper);
      wrapper.write(
        'pnpm',
        `#!/usr/bin/env bash\nif [ "$1" = audit ]; then echo '${JSON.stringify(CLEAN)}'; exit 0; fi\nexec '${real}' "$@"\n`,
      );
      run('chmod', ['+x', join(wrapper.dir, 'pnpm')]);
      const result = run('node', [join(ci, 'dependency-policy.ts'), '--audit'], {
        env: { ...NEUTRAL, PATH: `${wrapper.dir}${delimiter}${process.env['PATH'] ?? ''}` },
      });
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('dependency-policy: PASSED');
      expect(result.status).toBe(0);
    },
  );

  it('excepts from the licence list only lightningcss for development, and isbot', () => {
    const file = join(root, 'scripts/ci/license-allowlist.json');
    const { licenses, exceptions } = JSON.parse(readFileSync(file, 'utf8')) as {
      licenses: string[];
      exceptions: { license: string; reason: string }[];
    };
    for (const each of exceptions) expect(each.reason).not.toBe('');
    // The whole list, so that a second package or another version cannot slip in beside these.
    expect(exceptions.filter((each) => !licenses.includes(each.license))).toEqual([
      {
        family: 'lightningcss',
        version: '1.33.0',
        license: 'MPL-2.0',
        devOnly: true,
        reason: expect.any(String) as string,
      },
      {
        name: 'isbot',
        version: '5.2.8',
        license: 'Unlicense',
        reason: expect.stringContaining('owner, 2026-12-29') as string,
      },
    ]);
    expect(licenses.filter((id) => /GPL|MPL|Unlicense/.test(id))).toEqual([]);
  });
});

describe('dependency policy: locked packages that are not installed here', () => {
  const EXTRA = ['musl@1.0.0', 'lightningcss-linux-arm64-musl@1.0.0'];
  const lock = `${LOCK}${EXTRA.map(
    (key) => `  ${key}:\n    resolution: {integrity: ${INTEGRITY}}\n`,
  ).join('')}`;
  const musl = { name: 'musl', version: '1.0.0', license: 'MIT', reason: 'musl build' };
  const family = {
    family: 'lightningcss',
    version: '1.0.0',
    license: 'MPL-2.0',
    devOnly: true,
    reason: 'tooling',
  };
  const files = (exceptions: object[]): Record<string, string> => ({
    'pnpm-lock.yaml': lock,
    'scripts/ci/license-allowlist.json': manifest({ licenses: ['MIT', 'ISC'], exceptions }),
  });
  const view = {
    'musl@1.0.0': 'MIT',
    'lightningcss-linux-arm64-musl@1.0.0': 'MPL-2.0',
  };

  it('is red for each one that no entry names, and lists them', () => {
    const result = policy({ 'pnpm-lock.yaml': lock });
    for (const key of EXTRA) red(result, `${key}: not installed here and no entry names it`);
  });

  it('passes with an entry each and one for the family, listing every package', () => {
    const { status, output } = policy(files([musl, family]), { view }, ['--audit']);
    for (const key of EXTRA) expect(output).toContain(`  ${key} `);
    expect(output).toContain('dependency-policy: PASSED');
    expect(status).toBe(0);
  });

  it.each<[string, object[], Record<string, string>, string]>([
    [
      'a licence the registry contradicts',
      [musl, family],
      { ...view, 'musl@1.0.0': 'GPL-3.0-only' },
      'registry says',
    ],
    [
      'a licence the registry cannot give',
      [musl, family],
      { 'musl@1.0.0': 'MIT' },
      'no licence from the registry',
    ],
    [
      'a copyleft licence in the entry',
      [{ ...musl, license: 'GPL-3.0-only', reason: '' }, family],
      view,
      'musl@1.0.0',
    ],
    [
      'an entry for another version',
      [{ ...musl, version: '2.0.0' }, family],
      view,
      'no entry names it',
    ],
    [
      'a family entry not for development',
      [musl, { ...family, devOnly: false }],
      view,
      'must be devOnly',
    ],
  ])('rejects %s', (_, exceptions, answers, message) => {
    red(policy(files(exceptions), { view: answers }, ['--audit']), message);
  });

  it('stops at the first registry failure and stays red', () => {
    const result = policy(files([musl, family]), { view: {} }, ['--audit']);
    red(result, 'no licence from the registry; 1 further lookups not tried');
    expect(stub.calls().filter((call) => call.endsWith(' license --json'))).toHaveLength(1);
  });

  it('goes on after a version the registry does not have, and stays red for it', () => {
    const answers = { view, notFound: ['lightningcss-linux-arm64-musl@1.0.0'] };
    const result = policy(files([musl, family]), answers, ['--audit']);
    red(result, 'lightningcss-linux-arm64-musl@1.0.0: no licence from the registry');
    expect(result.output).not.toContain('not tried');
    expect(stub.calls().filter((call) => call.endsWith(' license --json'))).toHaveLength(2);
  });

  it('rejects a development-only family that a workspace package ships', () => {
    const shipped = files([musl, family]);
    shipped['pnpm-lock.yaml'] = `${lock.replace(
      "      '@x/app':",
      "      lightningcss-linux-arm64-musl: { specifier: 1.0.0, version: 1.0.0 }\n      '@x/app':",
    )}snapshots:\n  lightningcss-linux-arm64-musl@1.0.0: {}\n`;
    red(policy(shipped, { view }), 'is marked devOnly but is a production dependency');
  });
});

describe('dependency policy: the workspace file is a closed list', () => {
  it.each([
    'strictSsl: false',
    'verifyStoreIntegrity: false',
    'auditLevel: critical',
    'ignoredBuiltDependencies: [left]',
    'namedRegistries: {x: y}',
    'pnprServer: https://example.invalid/',
    'scriptShell: ./x.sh',
    'somethingNew: true',
    'catalog: {left: 1.0.0}',
  ])('rejects %s', (line) => {
    const key = line.split(':')[0] ?? '';
    red(policy({ 'pnpm-workspace.yaml': `${SETTINGS}${line}\n` }), `${key} is not allowed`);
  });

  const patched = (entry: string): Record<string, string> => ({
    'pnpm-workspace.yaml': `${SETTINGS}patchedDependencies:\n${entry}\n`,
    'patches/left.patch': 'x\n',
    'docs/left.patch': 'x\n',
  });

  it('accepts a patch with a reason under patches/', () => {
    const files = patched('  # upstream bug 1\n  left@1.0.0: patches/left.patch');
    expect(policy(files).status).toBe(0);
  });

  it.each([
    ['a patch without a reason', '  left@1.0.0: patches/left.patch', 'has no reason comment'],
    ['a patch outside patches/', '  # why\n  left@1.0.0: docs/left.patch', 'under patches/'],
    [
      'a patch that climbs out',
      '  # why\n  left@1.0.0: patches/../docs/left.patch',
      'under patches/',
    ],
    ['a missing patch file', '  # why\n  left@1.0.0: patches/none.patch', 'under patches/'],
  ])('rejects %s', (_, entry, message) => {
    red(policy(patched(entry)), message);
  });
});

describe('dependency policy: a removed peer', () => {
  const REMOVAL = "  'better-auth>vitest': '-'\n";
  const settings = (change: (text: string) => string): Record<string, string> => {
    const changed = change(SETTINGS);
    expect(changed).not.toBe(SETTINGS);
    return { 'pnpm-workspace.yaml': changed };
  };
  const beside = (line: string) => settings((text) => `${text}  ${line}\n`);

  it('passes for the optional peers on the list, which the registry confirms', () => {
    const { status, output } = policy({}, {}, ['--audit']);
    expect(output).toContain('dependency-policy: PASSED');
    expect(status).toBe(0);
    expect(stub.calls().filter((call) => call.startsWith('view better-auth@1.0.0'))).toHaveLength(
      1,
    );
  });

  it.each([
    ['a pair that is not on the list', "'better-auth>jose': '-'", 'better-auth>jose'],
    ['another parent', "'left>vitest': '-'", 'left>vitest'],
    ['a pattern without a parent', "vitest: '-'", 'vitest'],
    ['a parent with a version', "'better-auth@1>vitest': '-'", 'better-auth@1>vitest'],
    ['a longer path', "'left>better-auth>vitest': '-'", 'left>better-auth>vitest'],
  ])('is refused for %s', (_, line, name) => {
    red(policy(beside(line)), `overrides ${name}: may not be removed`);
  });

  it.each([
    ['of another dependency', "'better-auth>left': 1.0.0"],
    ['of the package itself', 'better-auth: 1.0.1'],
    ['of it below another package', "'left>better-auth': 1.0.1"],
    ['of some versions of it', "'better-auth@1': 1.0.1"],
  ])('is refused with a version override beside it: %s', (_, line) => {
    red(policy(beside(line)), 'only the listed removals may name this package');
  });

  it.each([
    ["' better-auth': 1.7.30", ' better-auth'],
    ["'better-auth ': 1.7.30", 'better-auth '],
    ["'left > better-auth': 1.7.30", 'left > better-auth'],
    ['"better-auth\\t": 1.7.30', 'better-auth\t'],
    ['"\\u00a0better-auth": 1.7.30', '\u00a0better-auth'],
    ["' better-auth>jose': '-'", ' better-auth>jose'],
    ["' left': 1.0.0", ' left'],
  ])('is refused with white space in a name beside it: %s', (line, name) => {
    red(policy(beside(line)), `overrides ${JSON.stringify(name)}: white space in the name`);
  });

  it('accepts an exact version of another package beside it', () => {
    expect(policy(beside('left: 1.0.0')).status).toBe(0);
  });

  it('is refused with a range beside it, as before', () => {
    red(policy(beside('left: ^1.0.0')), 'overrides left: the specifier is not an exact version');
  });

  it.each([
    ['missing', ''],
    ['turned into a version', "  'better-auth>vitest': 5.1.2\n"],
  ])('is stale on the list when the override is %s', (_, line) => {
    const files = settings((text) => text.replace(REMOVAL, line));
    red(policy(files), 'stale removal: better-auth>vitest is listed in the gate');
  });

  it('is stale when the package is gone', () => {
    const lock = LOCK.replace('  better-auth@1.0.0:', '  other@1.0.0:');
    red(policy({ 'pnpm-lock.yaml': lock }), 'stale removal: better-auth is not in the lockfile');
  });

  it.each<[string, object]>([
    ['a dependency', { dependencies: { vitest: '^5.0.0' }, peerDependencies: { pg: '^8.0.0' } }],
    ['a dependency as well', { dependencies: { vitest: '^5.0.0' } }],
    ['an optional dependency as well', { optionalDependencies: { vitest: '^5.0.0' } }],
    ['a peer that is required', { peerDependenciesMeta: { pg: { optional: true } } }],
    ['no peer at all', { peerDependencies: { pg: '^8.0.0' } }],
  ])('is refused for %s of the locked version', (_, change) => {
    const peers = { 'better-auth@1.0.0': { ...LIBRARY, ...change } };
    red(policy({}, { peers }, ['--audit']), 'vitest is not an optional peer of better-auth@1.0.0');
  });

  it.each<[string, Record<string, unknown>]>([
    ['is silent', {}],
    ['answers for another package', { 'better-auth@1.0.0': { ...LIBRARY, name: 'other' } }],
  ])('is refused when the registry %s', (_, peers) => {
    red(policy({}, { peers }, ['--audit']), 'the registry does not say what it depends on');
  });
});

describe('dependency policy: nothing printed carries a credential', () => {
  const clean = (result: { output: string }): void => {
    expect(result.output).not.toContain(SECRET);
  };

  it('in a specifier', () => {
    const changed = { ...ROOT_MANIFEST, devDependencies: { left: credentialUrl } };
    const result = policy({ 'package.json': manifest(changed) });
    red(result, 'devDependencies left');
    clean(result);
  });

  it('in an override', () => {
    const settings = `${SETTINGS}  left: ${credentialUrl}\n`;
    const result = policy({ 'pnpm-workspace.yaml': settings });
    red(result, 'overrides left');
    clean(result);
  });

  it('in the output of pnpm', () => {
    const result = policy({}, { installStatus: 1, installOutput: `cannot use ${credentialUrl}` });
    red(result, 'not in sync');
    clean(result);
  });

  it('in a password that holds an @', () => {
    const tail = ['ta', 'il'].join('');
    const url = ['https', '://user:p@ss@', tail, '@example.invalid/a@1'].join('');
    const result = policy({}, { installStatus: 1, installOutput: `cannot use ${url} now` });
    red(result, 'cannot use https://****@example.invalid/a@1 now');
    expect(result.output).not.toContain(tail);
  });

  it('in a commit subject', () => {
    made.commit({ 'pnpm-lock.yaml': `${LOCK}\n` }, `chore(deps): ${credentialUrl}`);
    const result = policy();
    expect(result.output).toContain('chore(deps): git+https://****@example.invalid');
    clean(result);
  });
});

describe('dependency policy: audit exceptions expire', () => {
  const bump = { 'package.json': manifest({ ...ROOT_MANIFEST, description: 'changed' }) };
  const line = (date: string): string => `GHSA-aaaa-bbbb-cccc ${date} no fix yet\n`;
  const critical = { audit: report('critical'), auditStatus: 1 };

  it.each(['9999-12-31', soon(92)])('rejects an expiry of %s', (date) => {
    const result = policy({ ...bump, 'scripts/ci/audit-exceptions.txt': line(date) }, critical);
    red(result, 'more than 90 days');
  });

  it('rejects an exception whose advisory is gone', () => {
    const result = policy({ ...bump, 'scripts/ci/audit-exceptions.txt': line(soon(30)) });
    red(result, 'stale exception: GHSA-aaaa-bbbb-cccc');
  });

  it('says that dependency commits are not reported for a whole history', () => {
    for (const [file, content] of Object.entries(FILES)) made.write(file, content);
    stub.answer(GOOD);
    const result = run('node', [join(ci, 'dependency-policy.ts')], {
      cwd: made.dir,
      env: { ...NEUTRAL, PATH: stub.path },
    });
    expect(result.stdout).toContain('dependency commits not reported');
  });
});
