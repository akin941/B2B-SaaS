/**
 * Runs ESLint with the repository's configuration on a scratch copy: loads the boundary check
 * cannot see are errors in apps, packages, modules and poc.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const RED: [string, string][] = [
  [
    'createRequire',
    "import { createRequire } from 'node:module';\nexport const r = createRequire;\n",
  ],
  [
    'createRequire under another name',
    "import { createRequire as load } from 'module';\nexport const r = load;\n",
  ],
  ['the module namespace', "import * as m from 'node:module';\nexport const r = m;\n"],
  ['a re-export of node:module', "export { createRequire as load } from 'node:module';\n"],
  ['a dynamic import of node:module', "export const load = () => import('node:module');\n"],
  ['getBuiltinModule', "export const m = process.getBuiltinModule('node:module');\n"],
  ['getBuiltinModule by string', "export const m = process['getBuiltinModule'];\n"],
  ['module.require', "export const m = module.require('node:fs');\n"],
  [
    'a line disable',
    '// eslint-disable-next-line\nexport const load = (name: string) => import(name);\n',
  ],
  ['a file disable', '/* eslint-disable */\nexport const load = (name: string) => import(name);\n'],
  ['eval', 'export const x: unknown = eval(\'import("x")\');\n'],
  ['indirect eval', "export const x: unknown = (0, eval)('1');\n"],
  ['the Function constructor', "export const f = new Function('return 1');\n"],
  [
    'Reflect.get on process',
    "export const x: unknown = Reflect.get(process, 'getBuiltin' + 'Module');\n",
  ],
  [
    'a computed member of process',
    "export const x: unknown = process['getBuiltin' + ('Module' as const)];\n",
  ],
  ['node:vm', "import { runInThisContext } from 'node:vm';\nexport const r = runInThisContext;\n"],
  ['worker_threads', "import { Worker } from 'worker_threads';\nexport const w = Worker;\n"],
  ['node:child_process', "export { spawn } from 'node:child_process';\n"],
  ['a dynamic import of node:vm', "export const load = () => import('node:vm');\n"],
  [
    'a web worker',
    "export const w = () => new Worker(new URL('../../identity/w.ts', import.meta.url));\n",
  ],
  [
    'a shared web worker',
    "export const w = () => new SharedWorker(new URL('./w.ts', import.meta.url));\n",
  ],
  ['the global Worker under another name', 'export const W = Worker;\n'],
  ['a member of globalThis', "export const w = () => new globalThis.Worker('./w.ts');\n"],
  ['a member of self', 'export const W = self.Worker;\n'],
  [
    'Worker destructured from globalThis',
    "const { Worker: W } = globalThis;\nexport const w = new W('x');\n",
  ],
  ['Worker destructured from self', 'export const { Worker } = self;\n'],
  ['SharedWorker destructured from window', 'export const { SharedWorker: S } = window;\n'],
  [
    'Worker assigned from globalThis',
    'let W: unknown;\n({ Worker: W } = globalThis);\nexport const w = W;\n',
  ],
  [
    'another name for globalThis',
    "const g = globalThis;\nexport const w = () => new g.Worker('x');\n",
  ],
  ['Worker from node:worker_threads', "export { Worker } from 'node:worker_threads';\n"],
  ['require() of a variable', 'export const load = (name: string): unknown => require(name);\n'],
  ['module.constructor', "export const m: unknown = module.constructor._load('node:path');\n"],
  ['import() of a variable', 'export const load = (name: string) => import(name);\n'],
  ['import() of a template', 'export const load = (name: string) => import(`./${name}.ts`);\n'],
  ['import() of a concatenation', "export const load = () => import('@aibos/' + 'ai-core');\n"],
];
const GREEN: [string, string][] = [
  ['import() of a literal', "export const load = () => import('./other.ts');\n"],
  ['a static import', "import { join } from 'node:path';\nexport const j = join;\n"],
  [
    'other members of the global object',
    'export const { crypto } = globalThis;\nexport const u = globalThis.crypto.randomUUID();\n',
  ],
  [
    'a Worker destructured from a library',
    "import * as lib from 'job-library';\nexport const { Worker } = lib;\n",
  ],
  [
    'a parameter named module',
    'export const ids = (xs: { id: string }[]) => xs.map((module) => module.id);\n',
  ],
  ['a field named require', 'export interface Rule {\n  require: boolean;\n}\n'],
  ['a variable named require', 'export const check = (require: boolean) => (require ? 1 : 0);\n'],
  [
    'a Worker class of a job library',
    "import { Worker } from 'job-library';\nexport const w = () => new Worker('queue');\n",
  ],
  [
    'a class named Worker of its own',
    'class Worker {\n  id = 1;\n}\nexport const w = new Worker();\n',
  ],
];
const PLACES = ['apps/server/src', 'packages/db/src', 'modules/crm/src', 'poc/common/src'];

const files = new Map<string, string>();
const add = (file: string, content: string): string => {
  files.set(file, content);
  return file;
};
const red = PLACES.flatMap((place, p) =>
  RED.map(([title, code], i) => [title, add(`${place}/red-${String(i)}.ts`, code), p] as const),
);
const green = PLACES.flatMap((place) =>
  GREEN.map(([title, code], i) => [title, add(`${place}/green-${String(i)}.ts`, code)] as const),
);
const CJS: [string, string][] = [
  ['require() of a variable', "const n = 'x';\nmodule.exports = require(n);\n"],
  ['require under another name', 'const r = require;\nmodule.exports = r;\n'],
  ['an indirect require', "module.exports = (0, require)('node:path');\n"],
  ['require.call', "module.exports = require.call(null, 'node:path');\n"],
  ['eval of require', "module.exports = eval('require');\n"],
  ['module.constructor._load', "module.exports = module.constructor._load('node:path');\n"],
  ['module[...]', "module.exports = module['req' + 'uire'];\n"],
  ['require of child_process', "module.exports = require('child_process');\n"],
  ['a disabled file', "/* eslint-disable */\nconst n = 'x';\nmodule.exports = require(n);\n"],
];
const cjs = CJS.map(
  ([title, code], i) => [title, add(`packages/db/src/red-${String(i)}.cjs`, code)] as const,
);
// CommonJS written in TypeScript gets the same two restrictions.
const CTS: [string, string][] = [
  ['require under another name', 'const r = require;\nexport = r;\n'],
  ['a member of module', 'const p: unknown = module.paths;\nexport = p;\n'],
];
const cts = CTS.map(
  ([title, code], i) => [title, add(`packages/db/src/red-${String(i)}.cts`, code)] as const,
);
const goodCjs = add('packages/db/src/green.cjs', "module.exports = require('node:path');\n");
const script = add('scripts/tool.ts', RED[0]?.[1] ?? '');
// The one exception of poc/: this file may start a process, and nothing else it may not.
const MIGRATE_TEST = 'poc/common/test/migrate.db.test.ts';
const excepted = add(
  MIGRATE_TEST,
  "import { spawnSync } from 'node:child_process';\nexport const s = spawnSync;\n",
);
const otherTest = add(
  'poc/common/test/other.db.test.ts',
  "export { spawn } from 'node:child_process';\n",
);

let messages: Map<string, string[]>;

beforeAll(() => {
  messages = lintFiles(scratch, files);
}, 120_000);

const RESTRICTIONS = /^no-(restricted-imports|restricted-syntax|restricted-globals|eval|new-func)$/;

describe('loads the boundary check cannot see', () => {
  it.each(red)('rejects %s in %s', (_, file) => {
    expect(messages.get(file)).toEqual(
      expect.arrayContaining([expect.stringMatching(RESTRICTIONS)]),
    );
  });

  it.each(green)('accepts %s in %s', (_, file) => {
    const found = messages.get(file);
    expect(found).toBeDefined();
    expect(found?.filter((rule) => RESTRICTIONS.test(rule) || rule === 'fatal')).toEqual([]);
  });

  it.each(cjs)('rejects %s in CommonJS', (_, file) => {
    expect(messages.get(file)).toEqual(
      expect.arrayContaining([expect.stringMatching(RESTRICTIONS)]),
    );
  });

  it.each(cts)('rejects %s in a .cts file', (_, file) => {
    expect(messages.get(file)).toEqual(expect.arrayContaining(['no-restricted-syntax']));
  });

  it('accepts require() of a literal in CommonJS', () => {
    expect(messages.get(goodCjs)?.filter((rule) => RESTRICTIONS.test(rule))).toEqual([]);
  });

  it('leaves scripts/ alone', () => {
    const found = messages.get(script);
    expect(found?.filter((rule) => RESTRICTIONS.test(rule))).toEqual([]);
  });
});

describe('the exception for the migrate test of the PoC', () => {
  const restricted = (file: string) =>
    messages.get(file)?.filter((rule) => RESTRICTIONS.test(rule) || rule === 'fatal');

  it('lets that file import node:child_process', () => {
    expect(restricted(excepted)).toEqual([]);
  });

  it('lets no other test file of poc/ do so', () => {
    expect(restricted(otherTest)).toEqual(['no-restricted-imports']);
  });

  it.each([
    ['node:vm', "export { runInThisContext } from 'node:vm';\n"],
    ['child_process without the prefix', "export { spawn } from 'child_process';\n"],
    ['a computed import', 'export const load = (name: string) => import(name);\n'],
  ])('gives that file no %s', { timeout: 60_000 }, (_, code) => {
    const directory = mkdtempSync(join(tmpdir(), 'eslint-exception-'));
    try {
      const found = lintFiles(directory, new Map([[MIGRATE_TEST, code]])).get(MIGRATE_TEST);
      expect(found).toEqual(expect.arrayContaining([expect.stringMatching(RESTRICTIONS)]));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
