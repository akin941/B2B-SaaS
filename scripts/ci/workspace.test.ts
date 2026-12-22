/**
 * Turborepo silently skips a package that lacks a script, so every workspace package must
 * declare the ones the root commands rely on.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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

/**
 * A package's own Turborepo configuration can take it out of a task, and its tests with it,
 * without any other sign. Only the root configures Turborepo.
 */
const packageTurboConfigs = (files: string[]): string[] =>
  files.filter((file) => /\/turbo\.jsonc?$/i.test(file));

const TASKS = ['test', 'typecheck', 'lint'];

interface Task {
  task: string;
  package: string;
  command: string;
}

/** The tasks Turborepo would run in `cwd`, without running them. */
function plannedTasks(cwd: string): Task[] {
  const turbo = join(root, 'node_modules/.bin/turbo');
  const output = execFileSync(turbo, ['run', ...TASKS, '--dry=json'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return (JSON.parse(output.slice(output.indexOf('{'))) as { tasks: Task[] }).tasks;
}

/** Every task that does not run for every package, as "task package". */
function dropped(tasks: Task[], names: string[]): string[] {
  return TASKS.flatMap((task) =>
    names
      .filter(
        (name) =>
          !tasks.some(
            (t) => t.task === task && t.package === name && t.command !== '<NONEXISTENT>',
          ),
      )
      .map((name) => `${task} ${name}`),
  );
}

const packageName = (dir: string): string =>
  (JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest).name ?? '';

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

  it('has no Turborepo configuration outside the root', () => {
    const files = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, encoding: 'utf8' },
    ).split('\0');
    expect(files).toContain('turbo.json');
    expect(packageTurboConfigs(files)).toEqual([]);
  });

  it.each(['modules/crm/turbo.json', 'modules/crm/turbo.jsonc', 'apps/web/x/Turbo.JSONC'])(
    'rejects %s',
    (file) => {
      expect(packageTurboConfigs(['turbo.json', 'src/turbo.json.ts', file])).toEqual([file]);
    },
  );

  it('runs test, typecheck and lint for every workspace package', () => {
    const names = directories.map(packageName);
    const tasks = plannedTasks(root);
    expect(dropped(tasks, names)).toEqual([]);
    for (const task of TASKS) {
      expect(tasks.filter((t) => t.task === task && t.package !== '//')).toHaveLength(names.length);
    }
  });

  it('notices a package that a turbo.jsonc takes out of its tests', () => {
    const copy = mkdtempSync(join(tmpdir(), 'turbo-'));
    try {
      for (const file of ['package.json', 'turbo.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
        cpSync(join(root, file), join(copy, file));
      }
      for (const dir of directories) {
        mkdirSync(join(copy, dir), { recursive: true });
        cpSync(join(root, dir, 'package.json'), join(copy, dir, 'package.json'));
      }
      writeFileSync(
        join(copy, 'modules/sample/turbo.jsonc'),
        '{ "extends": ["//"], "tasks": { "test": { "extends": false } } }',
      );
      const names = directories.map(packageName);
      expect(dropped(plannedTasks(copy), names)).toEqual(['test @aibos/module-sample']);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
