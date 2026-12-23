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
import { delimiter, join, resolve } from 'node:path';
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

/** Flags that run a task for fewer packages; some depend on what git sees, a count cannot. */
const NARROWING = /(^|\s)(--filter|-F|--affected|--only|--scope)(=|\s|$)/;

const narrowedScripts = (scripts: Record<string, string>): string[] =>
  TASKS.filter((task) => NARROWING.test(scripts[task] ?? ''));

/**
 * The tasks the root scripts would run in `cwd`, without running them: the gate calls the scripts,
 * so what they pass to Turborepo counts.
 */
function plannedTasks(cwd: string): Task[] {
  return TASKS.flatMap((script) => {
    const output = execFileSync('pnpm', ['run', script, '--dry=json'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        // A copy of the workspace has nothing installed; its turbo is this one.
        pnpm_config_verify_deps_before_run: 'false',
        PATH: `${join(root, 'node_modules/.bin')}${delimiter}${process.env['PATH'] ?? ''}`,
      },
    });
    const plan = JSON.parse(output.slice(output.indexOf('{'))) as { tasks: Task[] };
    return plan.tasks.filter((task) => task.task === script);
  });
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

  const rootScripts = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest)
    .scripts as Record<string, string>;

  /** The packages with a database suite that `pnpm test:db` does not start. */
  const withoutDatabaseTests = (chain: string, manifests: readonly Manifest[]): string[] => {
    const started = chain.split(' && ');
    return manifests
      .filter(({ name = '', scripts }) => {
        const command = `pnpm --filter ${name} test:db`;
        return scripts?.['test:db'] !== undefined && !started.includes(command);
      })
      .map(({ name = '' }) => name);
  };
  const manifests = directories.map(
    (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest,
  );

  it('starts the database tests of every package that has some', () => {
    const chain = rootScripts['test:db'] ?? '';
    expect(withoutDatabaseTests(chain, manifests)).toEqual([]);
    expect(manifests.filter(({ scripts }) => scripts?.['test:db']).length).toBeGreaterThan(2);
    // Every package with a database test has the script.
    const files = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    ).split('\0');
    const tested = directories.filter((dir) =>
      files.some((file) => file.startsWith(`${dir}/`) && file.endsWith('.db.test.ts')),
    );
    const scripted = directories.filter((_, i) => manifests[i]?.scripts?.['test:db']);
    // packages/testing has its own command, `pnpm test:leak`.
    expect(tested.filter((dir) => dir !== 'packages/testing')).toEqual(scripted);
  });

  it('notices a package whose database tests nobody starts', () => {
    const added = { name: '@aibos/organization', scripts: { 'test:db': 'vitest run' } };
    const chain = rootScripts['test:db'] ?? '';
    expect(withoutDatabaseTests(chain, [...manifests, added])).toEqual(['@aibos/organization']);
    // Half a name, or a mention that starts nothing, does not count.
    const similar = `${chain} && pnpm --filter @aibos/organization-x test:db && echo ${added.name}`;
    expect(withoutDatabaseTests(similar, [added])).toEqual(['@aibos/organization']);
  });

  it('has no root script that narrows a task', () => {
    expect(narrowedScripts(rootScripts)).toEqual([]);
  });

  it.each([
    '--filter=!@aibos/module-sample',
    '--filter @aibos/db',
    '-F @aibos/db',
    '--affected',
    '--only',
    '--scope=@aibos/db',
  ])('rejects a root script with %s', (flag) => {
    const scripts = { ...rootScripts, test: `${rootScripts['test'] ?? ''} ${flag}` };
    expect(narrowedScripts(scripts)).toEqual(['test']);
  });

  /** A copy of the manifests and the Turborepo setup, changed by `edit`. */
  function inCopy(edit: (copy: string) => void): string[] {
    const copy = mkdtempSync(join(tmpdir(), 'turbo-'));
    try {
      for (const file of ['package.json', 'turbo.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
        cpSync(join(root, file), join(copy, file));
      }
      for (const dir of directories) {
        mkdirSync(join(copy, dir), { recursive: true });
        cpSync(join(root, dir, 'package.json'), join(copy, dir, 'package.json'));
      }
      edit(copy);
      return dropped(plannedTasks(copy), directories.map(packageName));
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }

  it('notices a package that a turbo.jsonc takes out of its tests', () => {
    const found = inCopy((copy) => {
      writeFileSync(
        join(copy, 'modules/sample/turbo.jsonc'),
        '{ "extends": ["//"], "tasks": { "test": { "extends": false } } }',
      );
    });
    expect(found).toEqual(['test @aibos/module-sample']);
  });

  it('notices a package that the root script filters out', () => {
    const found = inCopy((copy) => {
      const file = join(copy, 'package.json');
      const text = readFileSync(file, 'utf8');
      const filtered = text.replace(
        '//#test:root"',
        '//#test:root --filter=!@aibos/module-sample"',
      );
      expect(filtered).not.toBe(text);
      writeFileSync(file, filtered);
    });
    expect(found).toEqual(['test @aibos/module-sample']);
  });
});
