/** Runs the real sbom.ts: with a recorded SBOM on a fixture, and with the real pnpm here. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';
import { stubPnpm } from './stub-pnpm.ts';

const stub = stubPnpm();
const made = repository();
afterAll(() => {
  stub.remove();
  made.remove();
});

made.write('apps/server/package.json', '{ "dependencies": { "@x/mod": "workspace:*" } }');
made.write('apps/web/package.json', '{ "dependencies": { "direct": "1.0.0" } }');
made.write('poc/runtime-x/package.json', '{ "name": "@aibos/poc-runtime-x" }');
made.write(
  'pnpm-lock.yaml',
  `---
lockfileVersion: '9.0'
importers:
  .:
    configDependencies: {}
packages: {}
snapshots: {}
---
lockfileVersion: '9.0'
importers:
  .: {}
  apps/server:
    dependencies:
      '@x/mod': { specifier: 'workspace:*', version: 'link:../../modules/mod' }
  apps/web:
    dependencies:
      direct: { specifier: 1.0.0, version: 1.0.0 }
    optionalDependencies:
      maybe: { specifier: 4.0.0, version: 4.0.0 }
  modules/mod:
    dependencies:
      '@scope/viamodule': { specifier: 2.0.0, version: 2.0.0(peer@1.0.0) }
  poc/runtime-x:
    dependencies:
      agent: { specifier: 7.0.0, version: 7.0.0 }
      direct: { specifier: 1.0.0, version: 1.0.0 }
packages:
  extra@5.0.0: {}
  'foreign@6.0.0': { os: [aix] }
snapshots:
  maybe@4.0.0:
    optionalDependencies:
      extra: 5.0.0
      foreign: 6.0.0
  extra@5.0.0: {}
  foreign@6.0.0: {}
  direct@1.0.0: {}
  '@scope/viamodule@2.0.0(peer@1.0.0)':
    dependencies:
      deep: 3.0.0
  deep@3.0.0: {}
  agent@7.0.0:
    dependencies:
      agent-core: 8.0.0
      deep: 3.0.0
  agent-core@8.0.0: {}
`,
);

const components = [
  { name: 'direct', version: '1.0.0' },
  { group: '@scope', name: 'viamodule', version: '2.0.0' },
  { name: 'deep', version: '3.0.0' },
  { name: 'maybe', version: '4.0.0' },
  { name: 'extra', version: '5.0.0' },
  { name: 'devtool', version: '1.0.0', scope: 'excluded' },
];
/** What only the PoC brings, as `pnpm sbom` lists it: like anything that runs. */
const pocOnly = [
  { name: 'agent', version: '7.0.0' },
  { name: 'agent-core', version: '8.0.0' },
  { group: '@aibos', name: 'poc-runtime-x', version: '0.0.0' },
];
const bom = (list: object[]): string =>
  JSON.stringify({ bomFormat: 'CycloneDX', components: list });
const OUT = 'dist/sbom/ai-business-os.cdx.json';

function sbom(content: string | undefined) {
  stub.answer({
    config: {},
    licenses: {},
    audit: {},
    ...(content === undefined ? {} : { sbom: content }),
  });
  const result = run('node', [join(ci, 'sbom.ts')], {
    cwd: made.dir,
    env: { ...NEUTRAL, PATH: stub.path },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('sbom', () => {
  it('passes a file holding every production dependency of the apps', () => {
    const { status, output } = sbom(bom(components));
    expect(output).toContain('sbom: PASSED');
    expect(output).toContain('5 production dependencies of apps/* checked');
    expect(status).toBe(0);
  });

  it('marks what only poc/ needs as not shipped, and nothing else', () => {
    const unknown = { name: 'other', version: '9.0.0' };
    expect(sbom(bom([...components, ...pocOnly, unknown])).status).toBe(0);
    const written = JSON.parse(readFileSync(join(made.dir, OUT), 'utf8')) as {
      components: { name: string; scope?: string }[];
    };
    const excluded = written.components.filter((c) => c.scope === 'excluded').map((c) => c.name);
    // `direct` and `deep` are used by the PoC too, and by the product.
    expect(excluded).toEqual(['devtool', 'agent', 'agent-core', 'poc-runtime-x']);
    expect(written.components).toHaveLength(components.length + pocOnly.length + 1);
  });

  it.each(['direct', 'viamodule', 'deep', 'maybe', 'extra'])('fails when %s is missing', (name) => {
    const { status, output } = sbom(bom(components.filter((c) => c.name !== name)));
    expect(output).toContain('production dependencies missing');
    expect(output).toContain(name);
    expect(status).toBe(1);
  });

  it('fails when a production dependency is marked as not shipped', () => {
    const marked = components.map((c) => (c.name === 'deep' ? { ...c, scope: 'excluded' } : c));
    expect(sbom(bom(marked)).status).toBe(1);
  });

  it.each([
    ['empty', ''],
    ['not JSON', '{'],
    ['another format', '{ "components": [{ "name": "a", "version": "1" }] }'],
    ['without components', bom([])],
  ])('fails a file that is %s', (_, content) => {
    expect(sbom(content).status).toBe(1);
  });

  it('fails when nothing is written, also with a file from an earlier run', () => {
    sbom(bom(components));
    expect(existsSync(join(made.dir, OUT))).toBe(true);
    expect(sbom(undefined).status).toBe(1);
  });

  it('writes and accepts the SBOM of this repository', { timeout: 60_000 }, () => {
    const result = run('node', [join(ci, 'sbom.ts')]);
    expect(result.stdout).toContain('sbom: PASSED');
    expect(result.status).toBe(0);
    const written = JSON.parse(readFileSync(join(root, OUT), 'utf8')) as {
      components: { name: string; scope?: string }[];
    };
    expect(written.components.length).toBeGreaterThan(0);
    const shipped = written.components.filter((c) => c.scope !== 'excluded').map((c) => c.name);
    // The authentication library names it as a peer; it must not bring it along.
    expect(shipped).toContain('better-auth');
    expect(shipped).not.toContain('vitest');
    // Only the adapter of the PoC uses it; the product's own zod stays.
    expect(written.components.map((c) => c.name)).toContain('ai');
    expect(shipped).not.toContain('ai');
    expect(shipped).not.toContain('poc-common');
    expect(shipped).toContain('zod');
  });
});
