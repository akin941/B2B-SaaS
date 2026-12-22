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

function problems(dir: string, manifest: Manifest, hasTsconfig: boolean): string[] {
  const [top, short] = dir.split('/') as [string, string];
  const name = top === 'modules' ? `@aibos/module-${short}` : `@aibos/${short}`;
  const found: string[] = [];
  if (manifest.name !== name) found.push('name');
  if (manifest.private !== true) found.push('private');
  if (manifest.type !== 'module') found.push('type');
  if (manifest.exports?.['.'] !== './src/index.ts') found.push('exports');
  for (const script of ['typecheck', 'lint', 'test']) {
    if (!manifest.scripts?.[script]) found.push(`scripts.${script}`);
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

  it.each(directories)('%s is complete', (dir) => {
    const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest;
    expect(problems(dir, manifest, existsSync(join(root, dir, 'tsconfig.json')))).toEqual([]);
  });
});
