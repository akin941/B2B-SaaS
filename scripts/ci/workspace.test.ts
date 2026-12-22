/**
 * Turborepo silently skips a package that lacks a script, so every workspace package must
 * declare the ones the root commands rely on.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

interface Manifest {
  name?: string;
  private?: boolean;
  type?: string;
  exports?: Record<string, string>;
  scripts?: Record<string, string>;
}

const SCRIPTS = {
  typecheck: 'tsc -p tsconfig.json',
  lint: 'eslint . --max-warnings 0',
  test: 'vitest run --passWithNoTests',
};

function problems(dir: string, manifest: Manifest, hasTsconfig: boolean): string[] {
  const [top, short] = dir.split('/') as [string, string];
  const name = top === 'modules' ? `@aibos/module-${short}` : `@aibos/${short}`;
  const found: string[] = [];
  if (manifest.name !== name) found.push('name');
  if (manifest.private !== true) found.push('private');
  if (manifest.type !== 'module') found.push('type');
  if (manifest.exports?.['.'] !== './src/index.ts') found.push('exports');
  // The exact command: `true`, `tsc --version` or `eslint . || true` must not count.
  for (const [script, command] of Object.entries(SCRIPTS)) {
    if (manifest.scripts?.[script] !== command) found.push(`scripts.${script}`);
  }
  if (!hasTsconfig) found.push('tsconfig.json');
  return found;
}

const directories = ['apps', 'packages', 'modules'].flatMap((top) =>
  readdirSync(join(root, top)).map((name) => `${top}/${name}`),
);

describe('workspace layout', () => {
  it('reports every missing requirement', () => {
    expect(problems('modules/crm', {}, false)).toEqual([
      'name',
      'private',
      'type',
      'exports',
      'scripts.typecheck',
      'scripts.lint',
      'scripts.test',
      'tsconfig.json',
    ]);
  });

  it.each([
    ['typecheck', 'true'],
    ['typecheck', 'tsc --version'],
    ['lint', 'true'],
    ['lint', 'eslint . --max-warnings 0 || true'],
    ['test', 'echo vitest run --passWithNoTests'],
  ])('rejects a %s script of "%s"', (script, command) => {
    const manifest = {
      name: '@aibos/db',
      private: true,
      type: 'module',
      exports: { '.': './src/index.ts' },
      scripts: { ...SCRIPTS, [script]: command },
    };
    expect(problems('packages/db', manifest, true)).toEqual([`scripts.${script}`]);
  });

  it.each(directories)('%s is complete', (dir) => {
    const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest;
    expect(problems(dir, manifest, existsSync(join(root, dir, 'tsconfig.json')))).toEqual([]);
  });
});
