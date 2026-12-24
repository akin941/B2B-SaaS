/**
 * Proves the boundary check can fail: every violation below is written into a scratch copy of
 * the workspace, and the real `pnpm boundaries` command must reject it naming the rule.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(import.meta.dirname, '../..');
const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: { boundaries: string };
};
const scratch = mkdtempSync(join(tmpdir(), 'boundaries-'));

/** Packages that do not exist yet but already have (or must be caught without) a rule. */
const FUTURE_PACKAGES = [
  'packages/runtime-fixture',
  'packages/unlisted-fixture',
  'poc/second-fixture',
];

function nameOf(dir: string): string {
  const [top, name] = dir.split('/') as [string, string];
  if (top === 'modules') return `@aibos/module-${name}`;
  return top === 'poc' ? `@aibos/poc-${name}` : `@aibos/${name}`;
}

function write(file: string, content: string): void {
  const path = join(scratch, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Declares and links a workspace dependency the way a pnpm install would. */
function declareDependency(fromDir: string, toDir: string): void {
  const link = join(scratch, fromDir, 'node_modules', nameOf(toDir));
  if (existsSync(link)) return;
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(relative(dirname(link), join(scratch, toDir)), link);
  const manifest = join(scratch, fromDir, 'package.json');
  const json = JSON.parse(readFileSync(manifest, 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  json.dependencies = { ...json.dependencies, [nameOf(toDir)]: 'workspace:*' };
  writeFileSync(manifest, JSON.stringify(json));
}

function boundaries(): { status: number | null; output: string } {
  const bin = join(root, 'node_modules/.bin');
  const run = spawnSync(scripts.boundaries, {
    cwd: scratch,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}` },
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

interface Violation {
  title: string;
  rule: string;
  /** Files to add; each value is the file content. */
  files: Record<string, string>;
  /** Workspace dependencies to declare first, so that the import resolves. */
  links?: [from: string, to: string][];
}

const imports = (specifier: string): string => `import '${specifier}';\nexport {};\n`;

const reexports = (specifier: string): string => `export * from '${specifier}';\n`;

/** Code outside apps, packages and modules must not become a way around the table. */
function bridge(title: string, from: string, file: string, target: string): Violation {
  const depth = (path: string): string => '../'.repeat(path.split('/').length - 1);
  const source = `${from}/src/violation.ts`;
  return {
    title,
    rule: 'no-code-outside-workspace',
    files: {
      [file]: reexports(`${depth(file) || './'}${target}/src/index.ts`),
      [source]: reexports(`${depth(source)}${file}`),
    },
  };
}

/** A forbidden direction, checked with the dependency both declared and undeclared. */
function direction(title: string, rule: string, from: string, to: string): Violation[] {
  const files = { [`${from}/src/violation.ts`]: imports(nameOf(to)) };
  return [
    { title: `${title} (declared dependency)`, rule, files, links: [[from, to]] },
    { title: `${title} (undeclared dependency)`, rule, files },
  ];
}

const violations: Violation[] = [
  ...direction('module -> ai-core', 'module-not-to-ai', 'modules/crm', 'packages/ai-core'),
  ...direction('module -> ai-ports', 'module-not-to-ai', 'modules/crm', 'packages/ai-ports'),
  ...direction(
    'module -> model-gateway',
    'module-not-to-ai',
    'modules/work',
    'packages/model-gateway',
  ),
  ...direction('module -> runtime', 'module-not-to-ai', 'modules/crm', 'packages/runtime-fixture'),
  ...direction('module -> another module', 'module-not-to-module', 'modules/crm', 'modules/work'),
  ...direction('module -> identity', 'module-allowed-deps', 'modules/crm', 'packages/identity'),
  ...direction('ai-core -> module', 'ai-core-not-to-module', 'packages/ai-core', 'modules/crm'),
  ...direction(
    'ai-core -> runtime',
    'ai-core-allowed-deps',
    'packages/ai-core',
    'packages/runtime-fixture',
  ),
  ...direction('apps/web -> server package', 'web-allowed-deps', 'apps/web', 'packages/db'),
  ...direction('apps/web -> apps/server', 'web-allowed-deps', 'apps/web', 'apps/server'),
  ...direction('apps/server -> apps/web', 'server-not-to-web', 'apps/server', 'apps/web'),
  ...direction('apps/web -> module', 'web-allowed-deps', 'apps/web', 'modules/crm'),
  ...direction(
    'platform package -> module',
    'platform-not-to-module',
    'packages/authz',
    'modules/crm',
  ),
  ...direction(
    'platform package -> ai package',
    'platform-not-to-ai',
    'packages/db',
    'packages/ai-core',
  ),
  ...direction('platform package -> app', 'platform-allowed-deps', 'packages/db', 'apps/server'),
  ...direction('runtime -> db', 'runtime-allowed-deps', 'packages/runtime-fixture', 'packages/db'),
  ...direction(
    'model-gateway -> module',
    'model-gateway-allowed-deps',
    'packages/model-gateway',
    'modules/crm',
  ),
  ...direction('contracts -> db', 'contracts-is-leaf', 'packages/contracts', 'packages/db'),
  ...direction('ai-ports -> db', 'ai-ports-allowed-deps', 'packages/ai-ports', 'packages/db'),
  // yaml resolves from the root of the workspace, zod does not: declared or not, both are refused.
  ...['yaml', 'zod', '@anthropic-ai/sdk', 'node:fs'].map((library): Violation => ({
    title: `ai-ports -> ${library}`,
    rule: 'ai-ports-no-library',
    files: { 'packages/ai-ports/src/violation.ts': imports(library) },
  })),
  {
    title: 'type-only import of a library in ai-ports',
    rule: 'ai-ports-no-library',
    files: {
      'packages/ai-ports/src/violation.ts': "import type {} from 'yaml';\nexport {};\n",
    },
  },
  // The agent and model SDKs: by name, resolved in the adapter's own folder or not at all, and by a
  // relative path to where the adapter's installation has them.
  ...[
    'modules/crm/src',
    'apps/server/src',
    'apps/web/src',
    'packages/ai-core/src',
    'packages/model-gateway/src',
    'packages/ai-ports/src',
    'packages/runtime-fixture/src',
    'poc/common/src',
    'scripts/ci',
  ].flatMap((directory) =>
    ['ai', '@ai-sdk/anthropic', '@anthropic-ai/sdk'].map((library): Violation => ({
      title: `${directory} -> ${library}`,
      rule: 'ai-sdk-restricted',
      files: { [`${directory}/violation.ts`]: imports(library) },
    })),
  ),
  ...['ai', '@ai-sdk/anthropic'].map((library): Violation => ({
    title: `a product package that declares ${library}`,
    rule: 'ai-sdk-restricted',
    files: {
      'modules/crm/package.json': JSON.stringify({
        name: '@aibos/module-crm',
        type: 'module',
        exports: { '.': './src/index.ts' },
        dependencies: { [library]: '1.0.0' },
      }),
      'modules/crm/src/violation.ts': imports(library),
      [`modules/crm/node_modules/${library}/package.json`]: JSON.stringify({
        name: library,
        type: 'module',
        exports: { '.': './index.js' },
      }),
      [`modules/crm/node_modules/${library}/index.js`]: 'export {};\n',
    },
  })),
  ...['ai', '@ai-sdk/anthropic'].map((library): Violation => ({
    title: `a relative path through node_modules to ${library}`,
    rule: 'ai-sdk-restricted',
    files: {
      'modules/crm/src/violation.ts': imports(
        `../../../poc/runtime-d1/node_modules/${library}/dist/index.js`,
      ),
    },
  })),
  ...direction(
    'unlisted package -> db',
    'unlisted-package',
    'packages/unlisted-fixture',
    'packages/db',
  ),
  ...direction(
    'non-test file -> testing',
    'testing-only-from-tests',
    'apps/server',
    'packages/testing',
  ),
  // The fake model is a server: the lint rule lets it be one because only tests can reach it.
  ...['apps/server', 'modules/crm', 'packages/db'].flatMap((from): Violation[] => [
    {
      title: `${from} imports the fake model by the package name`,
      rule: 'testing-only-from-tests',
      files: {
        [`${from}/src/violation.ts`]:
          "import { startFakeModel } from '@aibos/testing';\nexport const x = startFakeModel;\n",
      },
      links: [[from, 'packages/testing']],
    },
    {
      title: `${from} imports the fake model file`,
      rule: 'testing-only-from-tests',
      files: {
        [`${from}/src/violation.ts`]: imports('../../../packages/testing/src/eval/fake-model.ts'),
        'packages/testing/src/eval/fake-model.ts': 'export {};\n',
      },
    },
  ]),
  {
    title: 'type-only import is still a dependency',
    rule: 'module-not-to-ai',
    files: {
      'modules/crm/src/violation.ts': "import type {} from '@aibos/ai-core';\nexport {};\n",
    },
    links: [['modules/crm', 'packages/ai-core']],
  },
  {
    title: 'dynamic import is still a dependency',
    rule: 'module-not-to-ai',
    files: {
      'modules/crm/src/violation.ts': "export const load = () => import('@aibos/ai-core');\n",
    },
    links: [['modules/crm', 'packages/ai-core']],
  },
  {
    title: 'package -> poc',
    rule: 'no-poc-imports',
    files: {
      'poc/experiment.ts': 'export {};\n',
      'packages/db/src/violation.ts': imports('../../../poc/experiment.ts'),
    },
  },
  {
    title: 'script -> poc',
    rule: 'no-poc-imports',
    files: {
      'poc/experiment.ts': 'export {};\n',
      'scripts/violation.ts': imports('../poc/experiment.ts'),
    },
  },
  {
    title: "deep import of another package's src by relative path",
    rule: 'no-deep-import',
    files: {
      'packages/identity/src/internal.ts': 'export {};\n',
      'packages/authz/src/violation.ts': imports('../../identity/src/internal.ts'),
    },
  },
  {
    title: "deep import of another package's src by package name",
    rule: 'no-deep-import',
    files: {
      'packages/identity/src/internal.ts': 'export {};\n',
      'packages/authz/src/violation.ts': imports('@aibos/identity/src/internal.ts'),
    },
    links: [['packages/authz', 'packages/identity']],
  },
  ...['migrate', 'test-support'].flatMap((subpath): Violation[] => {
    const rule = `db-${subpath}-restricted`;
    const specifier = `@aibos/db/${subpath}`;
    return [
      {
        title: `module -> ${specifier}`,
        rule,
        files: { 'modules/crm/src/violation.ts': imports(specifier) },
        links: [['modules/crm', 'packages/db']],
      },
      {
        title: `package -> ${specifier}`,
        rule,
        files: { 'packages/identity/src/violation.ts': imports(specifier) },
        links: [['packages/identity', 'packages/db']],
      },
      {
        title: `script -> ${subpath} by relative path`,
        rule,
        files: {
          'scripts/violation.ts': imports(`../packages/db/src/${subpath}/index.ts`),
        },
      },
      {
        title: `the root entry of db re-exporting ${subpath}`,
        rule,
        files: { 'packages/db/src/index.ts': reexports(`./${subpath}/index.ts`) },
      },
    ];
  }),
  ...['migrate', 'test-support'].map((subpath): Violation => ({
    title: `a CI script beside the migration check -> ${subpath}`,
    rule: `db-${subpath}-restricted`,
    files: {
      'scripts/ci/violation.ts': imports(`../../packages/db/src/${subpath}/index.ts`),
    },
  })),
  ...[
    ...['modules/crm', 'packages/ai-core', 'packages/model-gateway', 'apps/web'],
    // Platform packages beside those on the list.
    ...['packages/authz', 'packages/audit', 'packages/organization'],
  ].map((from): Violation => ({
    title: `${from} -> @aibos/db/bootstrap`,
    rule: 'db-bootstrap-restricted',
    files: { [`${from}/src/violation.ts`]: imports('@aibos/db/bootstrap') },
    links: [[from, 'packages/db']],
  })),
  {
    title: 'type-only import of @aibos/db/bootstrap',
    rule: 'db-bootstrap-restricted',
    files: {
      'modules/crm/src/violation.ts':
        "import type { DbConfig } from '@aibos/db/bootstrap';\nexport type C = DbConfig;\n",
    },
    links: [['modules/crm', 'packages/db']],
  },
  {
    title: 'script -> bootstrap by relative path',
    rule: 'db-bootstrap-restricted',
    files: { 'scripts/violation.ts': imports('../packages/db/src/bootstrap/index.ts') },
  },
  {
    title: 'the root entry of db re-exporting bootstrap',
    rule: 'db-bootstrap-restricted',
    files: { 'packages/db/src/index.ts': reexports('./bootstrap/index.ts') },
  },
  ...[
    'gate/db.ts',
    'gate/auth-db.ts',
    'gate/runner.ts',
    'gate/connections.ts',
    'gate/context.ts',
  ].map((file): Violation => ({
    title: `package allowed at bootstrap -> packages/db/src/${file}`,
    rule: 'no-deep-import',
    files: { 'packages/identity/src/violation.ts': imports(`@aibos/db/src/${file}`) },
    links: [['packages/identity', 'packages/db']],
  })),
  ...[
    'packages/identity/src/violation.ts',
    'packages/identity/src/auth-port.ts',
    'packages/identity/test/violation.db.test.ts',
    'apps/server/src/violation.ts',
    'apps/server/src/violation.test.ts',
    'modules/crm/src/violation.ts',
    'scripts/violation.ts',
  ].flatMap((file) =>
    ['better-auth/minimal', '@better-auth/core'].map((library): Violation => ({
      title: `${file} -> ${library}`,
      rule: 'auth-library-restricted',
      files: { [file]: imports(library) },
    })),
  ),
  ...['modules/crm', 'packages/organization', 'packages/testing', 'packages/registry'].map(
    (from): Violation => ({
      title: `${from} -> @aibos/identity/better-auth`,
      rule: 'auth-adapter-restricted',
      files: { [`${from}/src/violation.ts`]: imports('@aibos/identity/better-auth') },
      links: [[from, 'packages/identity']],
    }),
  ),
  ...[
    'modules/crm/src/violation.ts',
    'apps/server/src/violation.ts',
    'packages/platform/src/violation.ts',
    'packages/db/src/violation.ts',
    'packages/testing/src/violation.test.ts',
    'poc/common/src/violation.ts',
    'scripts/violation.ts',
  ].map((file): Violation => ({
    title: `${file} -> pg-boss`,
    rule: 'queue-library-restricted',
    files: { [file]: imports('pg-boss') },
  })),
  {
    title: 'type-only import of the job library',
    rule: 'queue-library-restricted',
    files: {
      'modules/crm/src/violation.ts': "import type { Job } from 'pg-boss';\nexport type J = Job;\n",
    },
  },
  ...['modules/crm', 'packages/platform', 'packages/testing'].map((from): Violation => ({
    title: `${from} -> @aibos/events/worker`,
    rule: 'event-worker-restricted',
    files: { [`${from}/src/violation.ts`]: imports('@aibos/events/worker') },
    links: [[from, 'packages/events']],
  })),
  {
    title: 'the root entry of events re-exporting the worker',
    rule: 'event-worker-restricted',
    files: { 'packages/events/src/index.ts': reexports('./worker/index.ts') },
  },
  {
    title: 'a file of events beside the worker importing it',
    rule: 'event-worker-restricted',
    files: { 'packages/events/src/violation.ts': imports('./worker/process.ts') },
  },
  {
    title: 'the root entry of identity re-exporting the adapter',
    rule: 'auth-adapter-restricted',
    files: { 'packages/identity/src/index.ts': reexports('./better-auth/index.ts') },
  },
  // scripts/dev/seed.ts is exempt by its exact path, and for four entries. Its own imports are the
  // green side: `passes on the clean tree`.
  ...[
    ['the server', '../../apps/server/src/config.ts'],
    ['a module', '../../modules/crm/src/index.ts'],
    ['another package', '../../packages/contracts/src/index.ts'],
    ['the runner of migrations', '../../packages/db/src/migrate/index.ts'],
    ['the opener of the database', '../../packages/db/src/bootstrap/index.ts'],
    ['a deep path into identity', '../../packages/identity/src/users.ts'],
    ['a deep path into the adapter', '../../packages/identity/src/better-auth/database.ts'],
    ['a deep path into testing', '../../packages/testing/src/seed-command.ts'],
    ['the raw executor', '../../packages/testing/test/leak-gate/behaviour-database.ts'],
    ['a script of the CI', '../ci/helper.ts'],
    ['the driver', 'pg'],
    ['the library', 'better-auth/minimal'],
  ].map(([title = '', specifier = '']): Violation => ({
    title: `scripts/dev/seed.ts -> ${title}`,
    rule: 'seed-allowed-deps',
    files: { 'scripts/dev/seed.ts': imports(specifier), 'scripts/ci/helper.ts': 'export {};\n' },
  })),
  ...[
    'scripts/dev/seed2.ts',
    'scripts/dev/seed.mts',
    'scripts/ci/seed.ts',
    'apps/server/src/seed.ts',
  ].flatMap((file): Violation[] => {
    const up = file
      .split('/')
      .slice(1)
      .map(() => '..')
      .join('/');
    const to = (target: string) => ({ [file]: imports(`${up}/packages/${target}/index.ts`) });
    const testing: Violation = {
      title: `${file} -> packages/testing`,
      rule: 'testing-only-from-tests',
      files: to('testing/src'),
    };
    if (file.startsWith('apps/server/')) return [testing];
    const files = to('identity/src/better-auth');
    return [testing, { title: `${file} -> the adapter`, rule: 'auth-adapter-restricted', files }];
  }),
  ...[
    'apps/server/src/violation.ts',
    'apps/server/src/violation.test.ts',
    'packages/testing/src/violation.ts',
    'modules/crm/src/violation.ts',
    'poc/common/src/violation.ts',
    'scripts/ci/violation.ts',
    'scripts/ci/violation.db.test.ts',
    'scripts/dev/violation.ts',
  ].map((file): Violation => ({
    title: `${file} -> scripts/dev/seed.ts`,
    rule: 'seed-not-imported',
    files: {
      [file]: imports(
        `${file
          .split('/')
          .slice(1)
          .map(() => '..')
          .join('/')}/scripts/dev/seed.ts`,
      ),
    },
  })),
  {
    title: 'type-only import of the authentication library',
    rule: 'auth-library-restricted',
    files: {
      'packages/identity/src/violation.ts':
        "import type { BetterAuthOptions } from 'better-auth/minimal';\nexport type O = BetterAuthOptions;\n",
    },
  },
  ...['better-auth', 'better-auth/db/migration', 'better-auth/plugins', '@better-auth/core'].map(
    (library): Violation => ({
      title: `the adapter -> ${library}`,
      rule: 'auth-library-entries',
      files: { 'packages/identity/src/better-auth/violation.ts': imports(library) },
    }),
  ),
  ...['modules/crm', 'apps/server', 'packages/identity', 'packages/db'].flatMap((from) =>
    ['violation.ts', 'violation.test.ts'].map((file): Violation => ({
      title: `${from}/src/${file} -> the raw executor of the leak gate`,
      rule: 'leak-gate-restricted',
      files: {
        [`${from}/src/${file}`]: imports(
          '../../../packages/testing/test/leak-gate/behaviour-database.ts',
        ),
      },
    })),
  ),
  {
    title: 'the raw executor of the leak gate by package name',
    rule: 'leak-gate-restricted',
    files: {
      'modules/crm/src/violation.test.ts': imports(
        '@aibos/testing/test/leak-gate/behaviour-database.ts',
      ),
    },
    links: [['modules/crm', 'packages/testing']],
  },
  {
    title: 'the root entry of testing re-exporting the raw executor',
    rule: 'leak-gate-restricted',
    files: {
      'packages/testing/src/index.ts': reexports('../test/leak-gate/behaviour-database.ts'),
    },
  },
  // The one exception to `leak-gate-restricted` is the route suite, and it may lead nowhere.
  ...['behaviour', 'rows', 'catalog', 'allowlist'].map((name): Violation => ({
    title: `the root entry of testing re-exporting leak-gate/${name}.ts`,
    rule: 'leak-gate-restricted',
    files: { 'packages/testing/src/index.ts': reexports(`./leak-gate/${name}.ts`) },
  })),
  ...[
    './behaviour.ts',
    './rows.ts',
    '../database/tenant-probe.ts',
    '../database/index.ts',
    '@aibos/db',
    '@aibos/db/bootstrap',
    'kysely',
  ].map((target): Violation => ({
    title: `the route suite -> ${target}`,
    rule: 'route-gate-standalone',
    files: { 'packages/testing/src/leak-gate/routes.ts': imports(target) },
  })),
  ...['packages/testing/src/eval/violation.ts', 'packages/testing/test/violation.test.ts'].map(
    (file): Violation => ({
      title: `${file} -> the route suite directly`,
      rule: 'route-gate-importers',
      files: {
        [file]: imports(`${file.includes('/src/') ? '../' : '../src/'}leak-gate/routes.ts`),
      },
    }),
  ),
  // A fixtures file may use testing, and opens no database.
  ...['apps/server/test/violation.fixtures.ts'].map((file): Violation => ({
    title: `${file} -> @aibos/db/test-support`,
    rule: 'db-test-support-restricted',
    files: { [file]: imports('../../../packages/db/src/test-support/index.ts') },
  })),
  // Of the helpers of the server's tests, only those of the route suite may use test-only code.
  ...[
    'apps/server/test/support/other.ts',
    'apps/server/test/route-world.ts',
    'apps/server/test/support/other.fixtures.ts',
    'apps/server/test/nested/other.fixtures.ts',
  ].flatMap((file): Violation[] => [
    {
      title: `${file} -> packages/testing`,
      rule: 'testing-only-from-tests',
      files: {
        [file]: imports(`${'../'.repeat(file.split('/').length - 1)}packages/testing/src/index.ts`),
      },
    },
    {
      title: `${file} -> @aibos/db/test-support`,
      rule: 'db-test-support-restricted',
      files: {
        [file]: imports(
          `${'../'.repeat(file.split('/').length - 1)}packages/db/src/test-support/index.ts`,
        ),
      },
    },
  ]),
  {
    title: 'apps/server -> @aibos/db/test-support',
    rule: 'db-test-support-restricted',
    files: { 'apps/server/src/violation.ts': imports('@aibos/db/test-support') },
    links: [['apps/server', 'packages/db']],
  },
  {
    title: 'undeclared deep import of @aibos/db',
    rule: 'no-deep-import',
    files: { 'packages/identity/src/violation.ts': imports('@aibos/db/src/role-assert.ts') },
    links: [['packages/identity', 'packages/db']],
  },
  {
    title: 'relative deep import beside a declared subpath',
    rule: 'no-deep-import',
    files: {
      'apps/server/src/violation.ts': imports('../../../packages/db/src/migrate/run.ts'),
    },
  },
  {
    title: "relative import of another package's public entry",
    rule: 'no-relative-cross-package',
    files: { 'packages/authz/src/violation.ts': imports('../../identity/src/index.ts') },
  },
  {
    title: 'circular dependency inside a package',
    rule: 'no-circular',
    files: {
      'packages/db/src/cycle-a.ts': imports('./cycle-b.ts'),
      'packages/db/src/cycle-b.ts': imports('./cycle-a.ts'),
    },
  },
  {
    title: 'circular dependency between packages',
    rule: 'no-circular',
    files: {
      'packages/identity/src/index.ts': imports('@aibos/organization'),
      'packages/organization/src/index.ts': imports('@aibos/identity'),
    },
    links: [
      ['packages/identity', 'packages/organization'],
      ['packages/organization', 'packages/identity'],
    ],
  },
  {
    title: 'unresolvable import',
    rule: 'no-unresolvable',
    files: { 'packages/db/src/violation.ts': imports('not-a-real-package') },
  },
  bridge('module -> ai-core via scripts/', 'modules/crm', 'scripts/bridge.ts', 'packages/ai-core'),
  bridge('module -> module via infra/', 'modules/crm', 'infra/bridge.ts', 'modules/work'),
  bridge('module -> ai-core via a root file', 'modules/crm', 'bridge.ts', 'packages/ai-core'),
  bridge(
    'module -> ai-core via a new top-level directory',
    'modules/crm',
    'tools/bridge.ts',
    'packages/ai-core',
  ),
  bridge('apps/web -> server code via scripts/', 'apps/web', 'scripts/bridge.ts', 'packages/db'),
  {
    title: 'package -> scripts/',
    rule: 'no-code-outside-workspace',
    files: {
      'scripts/helper.ts': 'export {};\n',
      'packages/db/src/violation.ts': imports('../../../scripts/helper.ts'),
    },
  },
  {
    title: 'production file -> test file -> testing',
    rule: 'no-test-from-production',
    files: {
      'modules/crm/src/violation.ts': reexports('./helper.test.ts'),
      'modules/crm/src/helper.test.ts': reexports('@aibos/testing'),
    },
    links: [['modules/crm', 'packages/testing']],
  },
  ...[
    'packages/identity',
    'packages/organization',
    'packages/authz',
    'packages/ai-core',
    'packages/model-gateway',
    'packages/registry',
    'modules/crm',
    'apps/server',
  ].flatMap((to) => direction(`poc -> ${to}`, 'poc-allowed-deps', 'poc/common', to)),
  {
    title: 'package -> poc by package name',
    rule: 'no-poc-imports',
    files: { 'packages/testing/src/violation.ts': imports('@aibos/poc-common') },
    links: [['packages/testing', 'poc/common']],
  },
  {
    title: 'poc -> @aibos/db/migrate',
    rule: 'db-migrate-restricted',
    files: { 'poc/common/src/violation.ts': imports('@aibos/db/migrate') },
  },
  {
    title: 'poc -> a file inside the database gate',
    rule: 'no-deep-import',
    files: {
      'poc/common/src/violation.ts': imports('../../../packages/db/src/gate/db.ts'),
    },
  },
  {
    title: "poc -> another package's public entry by relative path",
    rule: 'no-relative-cross-package',
    files: {
      'poc/common/src/violation.ts': imports('../../../packages/contracts/src/index.ts'),
    },
  },
  {
    title: 'poc -> scripts/',
    rule: 'poc-no-code-outside-workspace',
    files: {
      'scripts/helper.ts': 'export {};\n',
      'poc/common/src/violation.ts': imports('../../../scripts/helper.ts'),
    },
  },
  // A file directly under poc/ is held to the same list as a package.
  ...['apps/server', 'modules/work'].map((to): Violation => ({
    title: `a loose file in poc/ -> ${to}`,
    rule: 'poc-allowed-deps',
    files: { 'poc/loose.ts': imports(`../${to}/src/index.ts`) },
  })),
  {
    title: 'poc/common -> a loose file in poc/ that re-exports product code',
    rule: 'poc-allowed-deps',
    files: {
      'poc/loose.ts': reexports('../apps/server/src/index.ts'),
      'poc/common/src/violation.ts': imports('../../loose.ts'),
    },
  },
  {
    title: 'a loose file in poc/ -> a file inside the database gate',
    rule: 'no-deep-import',
    files: { 'poc/loose.ts': imports('../packages/db/src/gate/db.ts') },
  },
  {
    title: 'a loose file in poc/ -> a package by relative path',
    rule: 'no-relative-cross-package',
    files: { 'poc/loose.ts': imports('../packages/contracts/src/index.ts') },
  },
  ...direction(
    'a second poc package -> apps/server',
    'poc-allowed-deps',
    'poc/second-fixture',
    'apps/server',
  ),
  ...['src/violation.ts', 'test/violation.db.test.ts'].map((file): Violation => ({
    title: `poc/common/${file} -> the catalog audit`,
    rule: 'leak-gate-restricted',
    files: {
      [`poc/common/${file}`]: imports('../../../packages/testing/src/leak-gate/catalog.ts'),
    },
  })),
  ...[
    'src/leak-gate/behaviour.ts',
    'src/leak-gate/rows.ts',
    'test/leak-gate/behaviour-database.ts',
  ].map((file): Violation => ({
    title: `the catalog audit test of the PoC -> ${file}`,
    rule: 'poc-catalog-audit-only',
    files: {
      'poc/common/test/catalog-audit.db.test.ts': imports(`../../../packages/testing/${file}`),
    },
  })),
  {
    title: 'the catalog audit test of the PoC -> a file inside the database gate',
    rule: 'poc-catalog-audit-only',
    files: {
      'poc/common/test/catalog-audit.db.test.ts': imports('../../../packages/db/src/gate/db.ts'),
    },
  },
  {
    title: 'production file -> a helper in the test directory',
    rule: 'no-test-from-production',
    files: { 'packages/db/src/violation.ts': imports('../test/gate.ts') },
  },
  ...['coverage', '.turbo'].map((folder): Violation => ({
    title: `forbidden import inside a source folder named ${folder}`,
    rule: 'module-not-to-ai',
    files: {
      [`modules/crm/src/${folder}/c.ts`]: imports('@aibos/ai-core'),
      'modules/crm/src/violation.ts': imports(`./${folder}/c.ts`),
    },
    links: [['modules/crm', 'packages/ai-core']],
  })),
];

/** Who may use the subpath entries of packages/db. */
const SUBPATH_IMPORTS: [file: string, specifier: string, from?: string][] = [
  ['apps/server/src/open.ts', '@aibos/db/bootstrap', 'apps/server'],
  ['apps/server/src/auth.ts', '@aibos/identity/better-auth'],
  ['packages/identity/src/issue.ts', '@aibos/db/bootstrap', 'packages/identity'],
  ['packages/platform/src/issue.ts', '@aibos/db/bootstrap', 'packages/platform'],
  ['packages/events/src/issue.ts', '@aibos/db/bootstrap', 'packages/events'],
  ['packages/testing/src/open.ts', '@aibos/db/bootstrap', 'packages/testing'],
  ['modules/crm/src/open.test.ts', '@aibos/db/bootstrap', 'modules/crm'],
  ['apps/server/src/migrate-step.ts', '@aibos/db/migrate', 'apps/server'],
  ['packages/testing/src/scratch.ts', '@aibos/db/migrate', 'packages/testing'],
  ['packages/testing/src/scratch-db.ts', '@aibos/db/test-support', 'packages/testing'],
  ['modules/crm/src/scratch.test.ts', '@aibos/db/test-support', 'modules/crm'],
  ['scripts/ci/check-migrations/extra.ts', '../../../packages/db/src/test-support/index.ts'],
  ['poc/common/src/open.ts', '@aibos/db/bootstrap'],
  ['poc/common/src/scratch.ts', '@aibos/db/test-support'],
  // Production code of poc/ may use packages/testing: nothing here ships.
  ['poc/common/src/fixture.ts', '@aibos/testing'],
  ['poc/common/src/config.ts', '@aibos/config'],
  ['poc/common/src/contracts.ts', '@aibos/contracts'],
];

/** Allowed directions: the rules must not reject these. */
const allowed: [from: string, to: string][] = [
  ['apps/server', 'modules/crm'],
  ['apps/server', 'packages/ai-core'],
  ['apps/web', 'packages/contracts'],
  ['modules/crm', 'packages/registry'],
  ['modules/crm', 'packages/audit'],
  ['packages/ai-core', 'packages/ai-ports'],
  ['packages/ai-ports', 'packages/contracts'],
  ['packages/model-gateway', 'packages/config'],
  ['packages/runtime-fixture', 'packages/ai-ports'],
  ['packages/identity', 'packages/db'],
  ['packages/testing', 'modules/crm'],
  ['poc/second-fixture', 'poc/common'],
];

const pristine = mkdtempSync(join(tmpdir(), 'boundaries-pristine-'));
const COPIED = ['apps', 'packages', 'modules', 'poc', 'scripts'];

const CONFIG = ['.dependency-cruiser.cjs', 'package.json', 'tsconfig.base.json'];

/** Restores the scratch workspace to the state of the real tree. */
function reset(): void {
  for (const entry of readdirSync(scratch)) {
    if (entry === 'node_modules' || CONFIG.includes(entry)) continue;
    rmSync(join(scratch, entry), { recursive: true, force: true });
  }
  for (const dir of COPIED) {
    cpSync(join(pristine, dir), join(scratch, dir), { recursive: true, verbatimSymlinks: true });
  }
}

beforeAll(() => {
  for (const dir of COPIED) {
    cpSync(join(root, dir), join(pristine, dir), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => !source.endsWith('.turbo'),
    });
  }
  for (const file of CONFIG) {
    cpSync(join(root, file), join(scratch, file));
  }
  mkdirSync(join(scratch, 'node_modules'));
  for (const entry of readdirSync(join(root, 'node_modules'))) {
    symlinkSync(join(root, 'node_modules', entry), join(scratch, 'node_modules', entry));
  }
  for (const dir of FUTURE_PACKAGES) {
    mkdirSync(join(pristine, dir, 'src'), { recursive: true });
    writeFileSync(
      join(pristine, dir, 'package.json'),
      JSON.stringify({ name: nameOf(dir), type: 'module', exports: { '.': './src/index.ts' } }),
    );
    writeFileSync(join(pristine, dir, 'src/index.ts'), 'export {};\n');
  }
  reset();
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  rmSync(pristine, { recursive: true, force: true });
});

// Every case runs dependency-cruiser on a tree of its own. Measured on a busy four-core machine:
// median 2.1 to 3.8 s, slowest 6.0 s; the default limit of 5 s made cases fail by load alone.
const BOUNDARY_TIMEOUT_MS = 30_000;

describe('boundary check', { timeout: BOUNDARY_TIMEOUT_MS }, () => {
  it('passes on the clean tree', () => {
    reset();
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it('actually reads every package entry point', () => {
    reset();
    const run = spawnSync(
      join(root, 'node_modules/.bin/depcruise'),
      ['--config', '.dependency-cruiser.cjs', '--output-type', 'json', '.'],
      // The graph grows with the repository and has passed the megabyte Node reads by default.
      { cwd: scratch, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    expect({ status: run.status, error: run.error }).toEqual({ status: 0, error: undefined });
    const { modules } = JSON.parse(run.stdout) as { modules: { source: string }[] };
    const sources = new Set(modules.map((m) => m.source));
    // Every directory the workspace globs name, so that a new package is covered by itself.
    const { packages } = parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as {
      packages: string[];
    };
    const entries = packages.flatMap((glob) => {
      const found = globSync(glob, { cwd: root }).filter((path) => path !== 'poc/README.md');
      expect(found, glob).not.toEqual([]);
      return found.map((dir) => `${dir}/src/index.ts`);
    });
    expect(entries.filter((entry) => !sources.has(entry))).toEqual([]);
  });

  it('allows the permitted directions, and testing from test files', () => {
    reset();
    for (const [index, [from, to]] of allowed.entries()) {
      declareDependency(from, to);
      write(`${from}/src/allowed-${String(index)}.ts`, imports(nameOf(to)));
    }
    declareDependency('modules/crm', 'packages/testing');
    write('modules/crm/src/allowed.test.ts', imports('@aibos/testing'));
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it('allows the declared subpaths of db from their permitted users', () => {
    reset();
    for (const [file, specifier, from] of SUBPATH_IMPORTS) {
      if (from !== undefined) declareDependency(from, 'packages/db');
      write(file, imports(specifier));
    }
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it('allows a runtime adapter of the PoC the agent and model SDKs', () => {
    reset();
    write(
      'poc/runtime-d1/src/allowed.ts',
      "import 'ai';\nimport '@ai-sdk/anthropic';\nexport {};\n",
    );
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it('allows the catalog audit test of the PoC the audit and its allow-list', () => {
    reset();
    write(
      'poc/common/test/catalog-audit.db.test.ts',
      ['catalog', 'allowlist']
        .map((name) => `import '../../../packages/testing/src/leak-gate/${name}.ts';\n`)
        .join('') + 'export {};\n',
    );
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it('ignores generated output at the repository root and under a package root', () => {
    reset();
    for (const dir of [
      'coverage',
      '.turbo',
      'packages/db/coverage',
      'modules/crm/.turbo',
      'poc/common/coverage',
      'poc/common/.turbo',
    ]) {
      write(`${dir}/generated.js`, imports('not-a-real-package'));
    }
    const { status, output } = boundaries();
    expect(output).toContain('no dependency violations found');
    expect(status).toBe(0);
  });

  it.each(violations)('rejects $title [$rule]', ({ rule, files, links }) => {
    reset();
    for (const [from, to] of links ?? []) declareDependency(from, to);
    for (const [file, content] of Object.entries(files)) write(file, content);
    const { status, output } = boundaries();
    expect(output).toContain(`error ${rule}:`);
    expect(status).not.toBe(0);
  });
});
