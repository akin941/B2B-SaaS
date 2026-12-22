/**
 * Runs ESLint with the repository's configuration on a scratch copy: loads the boundary check
 * cannot see are errors in apps, packages and modules.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { root, run } from './helpers.ts';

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
  ['import() of a variable', 'export const load = (name: string) => import(name);\n'],
  ['import() of a template', 'export const load = (name: string) => import(`./${name}.ts`);\n'],
  ['import() of a concatenation', "export const load = () => import('@aibos/' + 'ai-core');\n"],
];
const GREEN: [string, string][] = [
  ['import() of a literal', "export const load = () => import('./other.ts');\n"],
  ['a static import', "import { join } from 'node:path';\nexport const j = join;\n"],
];
const PLACES = ['apps/server/src', 'packages/db/src', 'modules/crm/src'];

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
const cjs = add('packages/db/src/red.cjs', 'const n = "x";\nmodule.exports = require(n);\n');
const script = add('scripts/tool.ts', RED[0]?.[1] ?? '');

const messages = new Map<string, string[]>();

beforeAll(() => {
  for (const file of ['eslint.config.js', 'tsconfig.base.json', 'package.json']) {
    cpSync(join(root, file), join(scratch, file));
  }
  symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'));
  for (const [file, content] of files) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), content);
  }
  for (const dir of [...PLACES.map(dirname), '.']) {
    const up = dir === '.' ? './' : '../../';
    writeFileSync(
      join(scratch, dir, 'tsconfig.json'),
      JSON.stringify({
        extends: `${up}tsconfig.base.json`,
        compilerOptions: { allowImportingTsExtensions: true },
        include: [dir === '.' ? 'scripts/**/*.ts' : 'src/**/*.ts'],
      }),
    );
  }
  const result = run(
    join(root, 'node_modules/.bin/eslint'),
    ['--format', 'json', ...files.keys()],
    { cwd: scratch },
  );
  const report = JSON.parse(result.stdout) as {
    filePath: string;
    messages: { ruleId: string | null }[];
  }[];
  for (const { filePath, messages: found } of report) {
    const file = [...files.keys()].find((name) => filePath.endsWith(`/${name}`)) ?? filePath;
    messages.set(
      file,
      found.map((message) => message.ruleId ?? 'fatal'),
    );
  }
}, 120_000);

const RESTRICTIONS = /^no-restricted-(imports|syntax)$/;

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

  it('rejects require() of a variable in CommonJS', () => {
    expect(messages.get(cjs)).toContain('no-restricted-syntax');
  });

  it('leaves scripts/ alone', () => {
    const found = messages.get(script);
    expect(found?.filter((rule) => RESTRICTIONS.test(rule))).toEqual([]);
  });
});
