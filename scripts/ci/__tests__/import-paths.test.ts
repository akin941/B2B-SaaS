/**
 * Runs the real import-paths.ts: green on this repository and on ordinary imports, red for every
 * way of loading what the boundary check does not see.
 */
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

const PG = '../../../node_modules/.pnpm/pg@8.23.1/node_modules/pg/lib/index.js';
const APP = 'apps/web/src/a.ts';
const SERVER = 'apps/server/src/a.ts';
const CJS = 'packages/db/src/a.cjs';
const HTML = 'apps/web/index.html';

let made: ReturnType<typeof repository>;
let base: string;

beforeAll(() => {
  made = repository();
  const files: Record<string, string> = {
    '.dependency-cruiser.cjs': readFileSync(join(root, '.dependency-cruiser.cjs'), 'utf8'),
    [HTML]: '<script type="module" src="/src/main.tsx"></script>\n',
    'apps/web/src/main.tsx': 'export {};\n',
  };
  for (const file of [
    'apps/web/src/other.ts',
    'apps/web/src/dir/index.ts',
    'apps/web/src/view.tsx',
    'apps/server/src/other.ts',
    'packages/db/src/other.ts',
    'packages/db/src/other.cjs',
    'packages/identity/src/w.ts',
  ]) {
    files[file] = 'export {};\n';
  }
  for (const file of [
    'apps/web/src/styles/app.css',
    'apps/web/public/favicon.svg',
    'apps/web/public/config.json',
    'apps/server/src/data.json',
    'packages/db/migrations/1.sql',
    'docs/plan.md',
  ]) {
    files[file] = '{}\n';
  }
  base = made.commit(files);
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
  const result = run('node', [join(ci, 'import-paths.ts')], { cwd: made.dir, env: NEUTRAL });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const NM = 'leads into node_modules';
const OUT = 'leads outside the repository';
const KIND = 'a kind of file that may not be imported here';
const UNREAD = 'code that no gate reads';
const NO_FILE = 'names no file';
const ENCODED = 'holds ?, # or %';
const INLINE = 'an inline script';
const script = (src: string): string => `<script type="module" src="${src}"></script>\n`;
/** A file of a kind nothing reads, next to the importer. */
const hidden = (file: string, code: string): Record<string, string> => ({
  [file.replace(/[^/]+$/, 'helper.es')]: "require('pg');\n",
  [file]: code,
});

const refused: [title: string, files: Record<string, string>, expected: string][] = [
  // A path into node_modules, in every form.
  ['a side-effect import', { [APP]: `import '${PG}';\n` }, NM],
  ['a static import', { [APP]: `import pg from '${PG}';\n` }, NM],
  ['a type import', { [APP]: `import type { P } from '${PG}';\n` }, NM],
  ['a type written as import()', { [APP]: `export type P = import('${PG}').P;\n` }, NM],
  ['a re-export', { [APP]: `export * from '${PG}';\n` }, NM],
  ['import = require', { [APP]: `import pg = require('${PG}');\n` }, NM],
  ['a dynamic import', { [APP]: `export const l = () => import('${PG}');\n` }, NM],
  ['a template literal', { [APP]: `export const l = () => import(\`${PG}\`);\n` }, NM],
  ['require()', { [CJS]: `require('${PG}');\n` }, NM],
  ['require() behind a type', { [SERVER]: `(require as any)(('${PG}' as string));\n` }, NM],
  ['vi.importActual', { [SERVER]: `await vi.importActual('${PG}');\n` }, NM],
  ['a new URL', { [APP]: `new URL('${PG}', import.meta.url);\n` }, NM],
  ['a new URL on a server', { [SERVER]: `new URL('${PG}', import.meta.url);\n` }, NM],
  [
    'a new URL whose types hide its shape',
    { [APP]: `new URL('${PG}' as const, import.meta.url as string);\n` },
    NM,
  ],
  [
    'a new URL with a comment inside import.meta.url',
    { [APP]: `new URL('${PG}', import.meta /* */.url);\n` },
    NM,
  ],
  ['another spelling of the folder', { [APP]: "import '../../../Node_Modules/pg';\n" }, NM],
  ['an encoded folder', { [APP]: "import '../../../node%5Fmodules/pg';\n" }, ENCODED],
  ['a path out of the repository', { [APP]: "import '../../../../x.ts';\n" }, OUT],
  [
    'a new URL out of the repository',
    { [SERVER]: "new URL('../../../../x', import.meta.url);\n" },
    OUT,
  ],
  ['an absolute path', { [APP]: "import '/node_modules/pg';\n" }, 'is an absolute path'],
  ['a data: address', { [SERVER]: "import 'data:text/javascript,export{}';\n" }, 'is a data:'],
  ['a file: address', { [SERVER]: "import 'file:///x.js';\n" }, 'is a file:'],
  ['a virtual module', { [APP]: "import 'virtual:x';\n" }, 'is a virtual:'],
  ['a package name that climbs out', { [APP]: "import 'react/../pg';\n" }, 'a path of its own'],
  ['a package name with a query', { [APP]: "import 'pg?worker';\n" }, ENCODED],
  ['a backslash', { [APP]: "import '..\\\\..\\\\x';\n" }, 'holds a backslash'],
  [
    'a new line inside a URL',
    { [APP]: "new URL('../../../node_mod\\nules/pg', import.meta.url);\n" },
    'holds a backslash',
  ],
  [
    'a generated folder',
    { 'apps/web/coverage/x.ts': '', [APP]: "import '../coverage/x.ts';\n" },
    'generated folder',
  ],
  // A file the boundary check does not read.
  [
    'an unread extension under @ts-expect-error',
    hidden(APP, "// @ts-expect-error\nimport './helper.es';\n"),
    KIND,
  ],
  ['an unread extension from CommonJS', hidden(CJS, "require('./helper.es');\n"), KIND],
  ['an unread source file that nothing imports', hidden(CJS, ''), UNREAD],
  ['a module of WebAssembly', { 'poc/common/src/x.wasm': '' }, UNREAD],
  ['a code extension in other letters', { 'apps/web/src/b.TS': '' }, UNREAD],
  [
    'require() of a file without an extension',
    { 'packages/db/src/helper': '', [CJS]: "require('./helper');\n" },
    KIND,
  ],
  [
    'a compiled addon beside the source',
    { 'packages/db/src/other.node': '', [CJS]: "require('./other');\n" },
    KIND,
  ],
  [
    'a compiled addon as the index of a directory',
    { 'packages/db/src/x/index.node': '', [CJS]: "require('./x');\n" },
    KIND,
  ],
  ['upper case', { 'apps/web/src/b.TS': '', [APP]: "import './b.TS';\n" }, KIND],
  [
    'a data file that is not for this place',
    { [SERVER]: "import '../../web/src/styles/app.css';\n" },
    KIND,
  ],
  ['a document', { [SERVER]: "import '../../../docs/plan.md';\n" }, KIND],
  ['a path that names nothing', { [APP]: "// @ts-expect-error\nimport './gone.es';\n" }, NO_FILE],
  ['a query on an unread file', hidden(APP, "import './helper.es?worker';\n"), ENCODED],
  ['?url', { [APP]: "import u from './other.ts?url';\n" }, ENCODED],
  ['a new URL of an unread file', hidden(APP, "new URL('./helper.es', import.meta.url);\n"), KIND],
  ['a page script out of node_modules', { [HTML]: script('../../node_modules/pg/x.js') }, NM],
  [
    'a page script from the root into node_modules',
    { [HTML]: script('/../../node_modules/x') },
    NM,
  ],
  [
    'a page script of an unread file',
    { 'apps/web/src/h.es': '', [HTML]: script('/src/h.es') },
    KIND,
  ],
  [
    'a page script that climbs out of public/',
    { 'apps/web/src/h.es': '', [HTML]: script('/../src/h.es') },
    'script "/../src/h.es"',
  ],
  [
    'a page script of another package',
    { [HTML]: script('../../packages/db/src/other.ts') },
    'leads out of apps/web',
  ],
  ['an inline page script', { [HTML]: `<script type="module">import '${PG}';</script>\n` }, INLINE],
  ['a page script in other letters', { [HTML]: '<SCRIPT SRC=/src/gone.es></SCRIPT>\n' }, NO_FILE],
  ['a second page', { 'apps/web/other.html': '<script\n type="module">x()</script>\n' }, INLINE],
  [
    'a file forced into a node_modules of the source',
    { 'apps/web/src/node_modules/x/h.es': '' },
    'under node_modules',
  ],
  ['a file that does not parse', { [APP]: 'import (;\n' }, 'cannot be read'],
];

const accepted: [title: string, files: Record<string, string>][] = [
  [
    'relative imports of code',
    {
      [APP]:
        "import './other.ts';\nimport './other.js';\nimport './other';\nimport './view';\n" +
        "import './dir';\nimport '../src/dir/';\nimport '../../web/src/other.ts';\n",
    },
  ],
  [
    'data files of the web application',
    {
      [APP]:
        "import './styles/app.css';\nimport c from '../public/config.json';\n" +
        "import i from '../public/favicon.svg';\n",
    },
  ],
  ['JSON elsewhere', { [SERVER]: "import d from './data.json';\n" }],
  ['CommonJS', { [CJS]: "require('./other.cjs');\nrequire('./other');\n" }],
  [
    'packages by name',
    {
      [APP]:
        "import 'react/jsx-runtime';\nimport '@aibos/contracts';\nimport 'node:fs';\n" +
        "import '#agent-sdk';\n",
    },
  ],
  [
    'a path read, not loaded, by a test',
    {
      [SERVER]:
        "new URL('../../../docs/plan.md', import.meta.url);\nnew URL('.', import.meta.url);\n" +
        "new URL('../../../packages/db/migrations/1.sql', import.meta.url);\n",
    },
  ],
  [
    'addresses that are not paths',
    {
      [SERVER]: "new URL(path, origin);\nnew URL('/api', base);\n",
      [APP]: 'new URL(value, BASE);\n',
    },
  ],
  ['a new URL of a file of the build', { [APP]: "new URL('./other.ts', import.meta.url);\n" }],
  [
    'other members of import.meta',
    { [APP]: 'export const e = [import.meta.env, import.meta.url, import.meta.dirname];\n' },
  ],
  [
    'a directory a web test reads',
    { 'apps/web/test/a.test.ts': "new URL('../src', import.meta.url);\n" },
  ],
  [
    'files of every other kind',
    Object.fromEntries(
      (
        'apps/server/.env.example apps/server/LICENSE apps/server/Dockerfile ' +
        'apps/server/src/__snapshots__/a.test.ts.snap apps/server/src/mail/invite.html ' +
        'apps/server/src/mail/invite.txt apps/server/fixtures/a.pdf apps/server/fixtures/a.csv ' +
        'apps/server/fixtures/a.yaml apps/server/fixtures/a.xlsx apps/web/public/a.png ' +
        'apps/web/public/a.ttf apps/web/public/a.woff apps/web/public/robots.txt ' +
        'apps/web/public/site.webmanifest packages/db/src/a.sql poc/common/bin/x.sh'
      )
        .split(' ')
        .map((file) => [file, '<script>x()</script>\n']),
    ),
  ],
  ['a page of public/, which is copied', { 'apps/web/public/x.html': '<script>x()</script>\n' }],
  ['a page script by a relative path', { [HTML]: script('./src/main.tsx') }],
  [
    'a page script of a file of public/',
    { 'apps/web/public/theme.js': '', [HTML]: script('/theme.js') },
  ],
  ['a page script of another host', { [HTML]: script('https://example.invalid/x.js') }],
];

describe('the import path check', () => {
  it('passes on this repository', () => {
    const result = run('node', [join(ci, 'import-paths.ts')]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it.each(accepted)('accepts %s', (_, files) => {
    const { status, output } = check(files);
    expect(output).toContain('import-paths: PASSED');
    expect(status).toBe(0);
  });

  it.each(refused)('refuses %s', (_, files, expected) => {
    const { status, output } = check(files);
    expect(output).toContain(expected);
    expect(status).toBe(1);
  });

  it('refuses a path that a link leads into node_modules', () => {
    const { status, output } = check(
      { 'node_modules/pg/index.js': '', [APP]: "import './linked/index.js';\n" },
      { 'apps/web/src/linked': '../../../node_modules/pg' },
    );
    expect(output).toContain(NM);
    expect(status).toBe(1);
  });

  it('reads a new file that is not committed, and not an ignored one', () => {
    expect(check({ [APP]: `import '${PG}';\n` }).status).toBe(1);
    expect(check({ '.gitignore': 'dist/\n', 'apps/web/dist/x.es': '' }).status).toBe(0);
  });

  it('cannot pass where there is nothing to check', () => {
    made.git('reset', '--quiet', '--hard', base);
    made.git('rm', '--quiet', '-r', 'apps', 'packages');
    const result = run('node', [join(ci, 'import-paths.ts')], { cwd: made.dir, env: NEUTRAL });
    expect(result.status).toBe(2);
  });

  it('is the command the gate runs', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['boundaries:paths']).toBe('node scripts/ci/import-paths.ts');
  });
});
