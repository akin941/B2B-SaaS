/** Runs the real tracked-generated.ts with the real .dependency-cruiser.cjs. */
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

let made: ReturnType<typeof repository>;
afterEach(() => {
  made.remove();
});

function check(files: Record<string, string>, links: Record<string, string> = {}) {
  made = repository();
  const config = readFileSync(join(root, '.dependency-cruiser.cjs'), 'utf8');
  for (const [link, target] of Object.entries(links)) symlinkSync(target, join(made.dir, link));
  made.commit({ '.dependency-cruiser.cjs': config, ...files });
  const result = run('node', [join(ci, 'tracked-generated.ts')], { cwd: made.dir, env: NEUTRAL });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('tracked files the boundary check does not read', () => {
  it.each([
    'coverage/bridge.ts',
    '.turbo/bridge.ts',
    'packages/db/coverage/bridge.ts',
    'modules/crm/.turbo/bridge.mjs',
    'apps/web/coverage/deep/bridge.cjs',
    '.superpowers/bridge.tsx',
    'packages/db/node_modules/bridge.js',
  ])('rejects %s', (file) => {
    const { status, output } = check({ [file]: 'export {};\n' });
    expect(output).toContain(`"${file}"`);
    expect(status).toBe(1);
  });

  it('rejects a tracked symlink standing in for an excluded folder', () => {
    const { status, output } = check({ 'a.txt': 'x\n' }, { coverage: 'scripts' });
    expect(output).toContain('"coverage"');
    expect(status).toBe(1);
  });

  it('passes source folders with the same names, and data files in generated ones', () => {
    const { status, output } = check({
      'modules/crm/src/coverage/c.ts': 'export {};\n',
      'packages/db/src/.turbo/c.ts': 'export {};\n',
      'coverage/report.html': '<html></html>\n',
      'scripts/a.ts': 'export {};\n',
    });
    expect(output).toContain('tracked-generated: PASSED');
    expect(status).toBe(0);
  });

  it('passes on this repository', () => {
    made = repository();
    const result = run('node', [join(ci, 'tracked-generated.ts')]);
    expect(result.stdout).toContain('tracked-generated: PASSED');
    expect(result.status).toBe(0);
  });
});
