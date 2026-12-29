/**
 * Runs the real import-stand-ins.ts on a copy of this repository's manifests and configurations:
 * green as they are, red for every way of putting a stand-in in the place of an import.
 */
import { readFileSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gitList } from '../git-range.ts';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

const CHECKED = /^(package\.json|tsconfig.*\.json|(vite|vitest|playwright)[\w.-]*\.config\.ts)$/;
const read = (file: string): string => readFileSync(join(root, file), 'utf8');

let made: ReturnType<typeof repository>;
let base: string;

beforeAll(() => {
  made = repository();
  const files = gitList([
    '-C',
    root,
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
    .filter((file) => CHECKED.test(basename(file)))
    .map((file): [string, string] => [file, read(file)]);
  base = made.commit(Object.fromEntries(files));
});

afterAll(() => {
  made.remove();
});

/** The copy with these files written over it. */
function check(files: Record<string, string>, links: Record<string, string> = {}) {
  made.git('reset', '--quiet', '--hard', base);
  made.git('clean', '--quiet', '-d', '--force', '-x');
  for (const [file, content] of Object.entries(files)) made.write(file, content);
  for (const [link, target] of Object.entries(links)) symlinkSync(target, join(made.dir, link));
  const result = run('node', [join(ci, 'import-stand-ins.ts')], { cwd: made.dir, env: NEUTRAL });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

type Json = Record<string, unknown>;

/** A JSON file of the repository with some of its members replaced. */
const json = (file: string, change: (content: Json) => Json): Record<string, string> => ({
  [file]: JSON.stringify(change(JSON.parse(read(file)) as Json)),
});

const manifest = (file: string, extra: Json): Record<string, string> =>
  json(file, (content) => ({ ...content, ...extra }));

/** A tsconfig of the repository, which may hold comments, with compiler options of its own. */
const options = (file: string, compilerOptions: Json): Record<string, string> => ({
  [file]: JSON.stringify({ extends: '../../tsconfig.base.json', compilerOptions }),
});

const config = (body: string, imports = "import { defineConfig } from 'vitest/config';\n") =>
  `${imports}export default defineConfig(${body});\n`;

const replaced = (file: string, from: string, to: string): Record<string, string> => {
  const content = read(file);
  if (!content.includes(from)) throw new Error(`${file} does not hold ${from}`);
  return { [file]: content.replace(from, to) };
};

const CRM = 'modules/crm/package.json';
const UNIT = 'modules/crm/vitest.config.ts';
const UNIT_TEXT = 'packages/db/vitest.config.ts';
const TRIAL = 'poc/runtime-a/vitest.trial.config.ts';
const RUNTIME_A = 'poc/runtime-a/package.json';
const WEB = 'apps/web/vite.config.ts';
const NOT_PINNED = 'is not a pinned configuration';

const refused: [title: string, files: Record<string, string>, expected: string][] = [
  // package.json
  ['imports to a bare package', manifest(CRM, { imports: { '#x': 'pg' } }), '"imports"'],
  ['imports to a stand-in', manifest(CRM, { imports: { '#x': './src/stub.ts' } }), '"imports"'],
  ['the browser field', manifest('apps/web/package.json', { browser: { zod: 'pg' } }), '"browser"'],
  ['main', manifest(CRM, { main: './other.js' }), '"main"'],
  ['types of another version', manifest(CRM, { typesVersions: {} }), '"typesVersions"'],
  ['a published directory', manifest(CRM, { publishConfig: {} }), '"publishConfig"'],
  ['injected dependencies', manifest(CRM, { dependenciesMeta: {} }), '"dependenciesMeta"'],
  [
    'a condition of exports',
    manifest(CRM, {
      exports: { '.': { development: './src/a.ts', default: './src/index.ts' } },
    }),
    '"exports" "."',
  ],
  ['exports outside the package', manifest(CRM, { exports: { '.': './../a.ts' } }), '"exports"'],
  [
    'exports into node_modules',
    manifest(CRM, { exports: { '.': './node_modules/pg/lib/index.js' } }),
    '"exports"',
  ],
  [
    'exports climbing inside src',
    manifest(CRM, { exports: { '.': './src/../../work/src/index.ts' } }),
    '"exports"',
  ],
  ['exports as one string', manifest(CRM, { exports: './src/index.ts' }), 'a map of subpaths'],
  [
    'a subpath pattern of exports',
    manifest(CRM, { exports: { './*': './src/index.ts' } }),
    '"exports"',
  ],
  [
    'a nested package.json',
    { 'apps/web/src/package.json': '{"imports":{"#x":"./m.js"}}' },
    'belongs at the root',
  ],
  [
    'imports in the root package.json',
    manifest('package.json', { imports: { '#x': 'pg' } }),
    '"imports"',
  ],
  [
    'another target in the allowed imports',
    manifest(RUNTIME_A, { imports: { '#agent-sdk': 'pg' } }),
    'must be exactly',
  ],
  [
    'a second entry in the allowed imports',
    manifest(RUNTIME_A, {
      imports: { '#agent-sdk': './src/agent-sdk.absent.ts', '#x': 'pg' },
    }),
    'must be exactly',
  ],
  // Scripts
  [
    'a package script with a Node hook',
    manifest(CRM, { scripts: { test: 'node --import ./hook.ts src/index.ts' } }),
    'not one of the scripts',
  ],
  [
    'a package script with a configuration of its own',
    manifest(CRM, { scripts: { test: 'vitest run --config other.ts' } }),
    'not one of the scripts',
  ],
  ...[
    'node --import ./hook.ts a.ts',
    'node --require=./hook.cjs a.ts',
    'node -r ./hook.cjs a.ts',
    'node --loader ./hook.ts a.ts',
    'node --conditions development a.ts',
    'node -C development a.ts',
    'node --env-file=.env a.ts',
    'node --experimental-config-file=node.config.json a.ts',
    "NODE_OPTIONS='--import ./h.ts' node a.ts",
    'NODE_PATH=stubs node a.ts',
    'vitest run --alias.zod=pg',
  ].map((script): [string, Record<string, string>, string] => [
    `a root script: ${script}`,
    manifest('package.json', { scripts: { x: script } }),
    'changes what is loaded',
  ]),
  ...['--config other.ts', '--config=other.config.ts', '-c other.ts', '--config ../vite.config.ts']
    .concat('--config "$CONFIG"')
    .map((flag): [string, Record<string, string>, string] => [
      `a root script: vitest run ${flag}`,
      manifest('package.json', { scripts: { x: `vitest run ${flag}` } }),
      'names a configuration that is not checked',
    ]),
  // Vite, Vitest and Playwright
  ['resolve.alias', { [UNIT]: config("{ resolve: { alias: { zod: 'pg' } } }") }, NOT_PINNED],
  ['test.alias', { [UNIT]: config("{ test: { alias: { zod: 'pg' } } }") }, NOT_PINNED],
  [
    'a plugin that resolves',
    { [UNIT]: config("{ plugins: [{ name: 'x', resolveId: () => null }] }") },
    NOT_PINNED,
  ],
  [
    'projects',
    { [UNIT]: config("{ test: { projects: [{ resolve: { alias: { zod: 'pg' } } }] } }") },
    NOT_PINNED,
  ],
  [
    'a configuration that is a function',
    { [UNIT]: config("() => ({ resolve: { alias: { zod: 'pg' } } })") },
    NOT_PINNED,
  ],
  ['a re-export', { [UNIT]: "export { default } from './other.ts';\n" }, NOT_PINNED],
  [
    'a statement after the pinned text',
    { [UNIT]: `${read(UNIT_TEXT)}process.env['NODE_OPTIONS'] = '--import ./hook.ts';\n` },
    NOT_PINNED,
  ],
  ['a configuration that does not parse', { [UNIT]: 'export default {' }, 'cannot be read'],
  [
    'paths through resolve.tsconfigPaths',
    { [UNIT]: config('{ resolve: { tsconfigPaths: true } }') },
    NOT_PINNED,
  ],
  [
    'an alias in the web build',
    replaced(WEB, 'plugins: [react()],', "plugins: [react()], resolve: { alias: { zod: 'pg' } },"),
    NOT_PINNED,
  ],
  [
    'a plugin of the bundler',
    replaced(WEB, 'sourcemap: false', 'sourcemap: false, rolldownOptions: { plugins: [] }'),
    NOT_PINNED,
  ],
  [
    'a regular expression of a pinned alias',
    replaced(
      'packages/testing/test/leak-gate/listing/vitest.config.ts',
      'behaviour-database\\.ts$/',
      'behaviour\\.ts$/',
    ),
    NOT_PINNED,
  ],
  [
    'the trial configuration with another alias',
    replaced(TRIAL, "'#agent-sdk': entry", "'#agent-sdk': entry, zod: 'pg'"),
    NOT_PINNED,
  ],
  [
    'the trial configuration with another source of the entry',
    replaced(TRIAL, "from './src/sdk.ts'", "from './src/other.ts'"),
    NOT_PINNED,
  ],
  [
    'the trial configuration elsewhere',
    { 'apps/web/vitest.trial.config.ts': read(TRIAL) },
    'apps/web/vitest.trial',
  ],
  [
    'a pinned configuration of one place in another',
    { 'modules/crm/vite.config.ts': read(WEB) },
    NOT_PINNED,
  ],
  ['a new name', { 'apps/web/vite.preview.config.mts': config('{}') }, NOT_PINNED],
  ['a configuration at the root', { 'vite.config.js': config('{}') }, NOT_PINNED],
  ['a workspace file', { 'vitest.workspace.json': '[]' }, NOT_PINNED],
  // TypeScript
  [
    'paths',
    options('apps/web/tsconfig.json', { paths: { zod: ['../../x'] } }),
    'compilerOptions "paths"',
  ],
  ['baseUrl', options('apps/web/tsconfig.json', { baseUrl: '.' }), '"baseUrl"'],
  ['rootDirs', options('apps/web/tsconfig.json', { rootDirs: [] }), '"rootDirs"'],
  [
    'jsxImportSource',
    options('apps/web/tsconfig.json', { jsxImportSource: './shim' }),
    '"jsxImportSource"',
  ],
  ['customConditions', options('modules/crm/tsconfig.json', { customConditions: [] }), 'custom'],
  ['another base', { 'modules/crm/tsconfig.json': '{"extends":"./own.json"}' }, 'may extend only'],
  [
    'a base from a package',
    { 'modules/crm/tsconfig.json': '{"extends":"a/tsconfig.base.json"}' },
    'may extend only',
  ],
  [
    'two bases',
    { 'modules/crm/tsconfig.json': '{"extends":["../../tsconfig.base.json"]}' },
    'may extend only',
  ],
  ['project references', { 'modules/crm/tsconfig.json': '{"references":[]}' }, '"references"'],
  ['a tsconfig that cannot be read', { 'modules/crm/tsconfig.json': '{' }, 'cannot be read'],
  ['a jsconfig', { 'apps/web/e2e/jsconfig.json': '{}' }, 'a jsconfig'],
];

describe('import stand-ins', () => {
  it('passes on this repository', () => {
    const result = run('node', [join(ci, 'import-stand-ins.ts')]);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('import-stand-ins: PASSED');
    expect(result.status).toBe(0);
  });

  it('passes on the copy, and whatever the comments and the layout of a configuration', () => {
    const { status, output } = check({ [TRIAL]: `// Another comment.\n\n${read(TRIAL)}` });
    expect(output).toContain('import-stand-ins: PASSED');
    expect(status).toBe(0);
  });

  it('allows a new package the two configurations every package has', () => {
    const { status, output } = check({
      'modules/new/vitest.config.ts': read(UNIT_TEXT),
      'modules/new/vitest.db.config.ts': read('packages/db/vitest.db.config.ts'),
    });
    expect(output).toContain('import-stand-ins: PASSED');
    expect(status).toBe(0);
  });

  it.each(refused)('rejects %s', (_title, files, expected) => {
    const { status, output } = check(files);
    expect(output).toContain('import-stand-ins: FAILED');
    expect(output).toContain(expected);
    expect(status).toBe(1);
  });

  it('rejects a symbolic link, which a tool would follow', () => {
    const { status, output } = check({}, { 'modules/linked': 'crm' });
    expect(output).toContain('modules/linked: is a symbolic link');
    expect(status).toBe(1);
  });

  it('fails closed where there is nothing to check', () => {
    made.git('reset', '--quiet', '--hard', base);
    const empty = repository();
    const result = run('node', [join(ci, 'import-stand-ins.ts')], { cwd: empty.dir, env: NEUTRAL });
    empty.remove();
    expect(result.status).toBe(2);
  });
});
