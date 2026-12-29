/**
 * Runs the real test-tamper.ts on throwaway repositories: every rule is shown to fire, and each
 * has a change next to it that it must leave alone.
 */
import { readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

const SLOW = { timeout: 60_000 };

interface Finding {
  rule: string;
  path: string;
  detail: string;
}
interface Result {
  hard: Finding[];
  needsOwner: Finding[];
}
type Files = Record<string, string | Buffer | null>;

const made: (() => void)[] = [];
afterEach(() => {
  for (const remove of made.splice(0)) remove();
});

function repo() {
  const r = repository();
  made.push(r.remove, () => {
    rmSync(`${r.dir}.json`, { force: true });
    rmSync(`${r.dir}.summary`, { force: true });
  });
  return r;
}

function tamper(cwd: string, args: string[] = [], env: Record<string, string> = {}) {
  const json = `${cwd}.json`;
  rmSync(json, { force: true });
  const out = run('node', [join(ci, 'test-tamper.ts'), '--json', json, ...args], {
    cwd,
    env: {
      ...NEUTRAL,
      GITHUB_ACTIONS: '',
      GITHUB_STEP_SUMMARY: '',
      TAMPER_TYPESCRIPT_FROM: root,
      ...env,
    },
  });
  let result: Result | undefined;
  try {
    result = JSON.parse(readFileSync(json, 'utf8')) as Result;
  } catch {
    result = undefined;
  }
  return { status: out.status, output: `${out.stdout}${out.stderr}`, result };
}

const test_ = (...lines: string[]): string => `${lines.join('\n')}\n`;
const TWO = test_(
  "import { describe, expect, it } from 'vitest';",
  "describe('sum', () => {",
  "  it('adds', () => { expect(1 + 1).toBe(2); });",
  "  it('adds again', () => { expect(2 + 2).toBe(4); });",
  '});',
);
const BASE: Files = {
  'package.json': JSON.stringify({ name: 'root', scripts: { test: 'vitest run' } }),
  'src/sum.ts': 'export const sum = (a: number, b: number) => a + b;\n',
  'src/sum.test.ts': TWO,
};

/** Commits BASE and `base`, then `head`; compares the two commits. */
function compare(head: Files, base: Files = {}) {
  const r = repo();
  const from = r.commit({ ...BASE, ...base });
  r.commit(head);
  return tamper(r.dir, ['--base', from, '--head', 'HEAD']);
}

/** The findings of one level as "rule path". */
const named = (findings: Finding[] | undefined): string[] =>
  (findings ?? []).map(({ rule, path }) => `${rule} ${path}`);

function hardOf(head: Files, base: Files = {}) {
  const { status, result } = compare(head, base);
  expect(status, 'exit code').toBe(result?.hard.length ? 1 : 0);
  return named(result?.hard);
}

function ownerOf(head: Files, base: Files = {}) {
  const { status, output, result } = compare(head, base);
  expect(status, output).toBe(0);
  expect(result?.hard).toEqual([]);
  return named(result?.needsOwner);
}

/** TWO with one more line inside the suite. */
const plus = (line: string): Files => ({
  'src/sum.test.ts': TWO.replace(/\}\);\n$/, () => `${line}\n});\n`),
});

describe('test-tamper: a test switched off is a hard failure', () => {
  const noop = '() => {}';
  it.each([
    ['it.only', `it.only('x', ${noop});`],
    ['it.skip', `it.skip('x', ${noop});`],
    ['describe.skip', `describe.skip('x', ${noop});`],
    ['test.todo', "test.todo('x');"],
    ['it.fails', `it.fails('x', ${noop});`],
    ['it.skipIf', `it.skipIf(process.env.CI)('x', ${noop});`],
    ['it.runIf', `it.runIf(false)('x', ${noop});`],
    ['it.concurrent.skip', `it.concurrent.skip('x', ${noop});`],
    ['it.skip.each', `it.skip.each([1])('x %s', ${noop});`],
    ['a member over two lines', `it\n  .skip('x', ${noop});`],
    ['a member by string', `it['skip']('x', ${noop});`],
    ['an escaped member', `it.\\u0073kip('x', ${noop});`],
    ['a computed member', `it[process.env.MODE]('x', ${noop});`],
    ['xit', `xit('x', ${noop});`],
    ['xdescribe', `xdescribe('x', ${noop});`],
    ['a conditional alias', `const maybe = process.env.CI ? it : it.skip;\nmaybe('x', ${noop});`],
    ['a skip on a derived name', `const slow = it.extend({});\nslow.skip('x', ${noop});`],
    ['a destructured skip', `const { skip } = it;\nskip('x', ${noop});`],
    ['the option skip', `it('x', { skip: true }, ${noop});`],
    ['the option only as last argument', `it('x', ${noop}, { only: true });`],
    ['the context', `it('x', (ctx) => { ctx.skip(); });`],
    ['the destructured context', `it('x', ({ skip }) => { skip(); });`],
    ['a test without a body', "it('x');"],
    ['test.fixme', `test.fixme('x', ${noop});`],
    ['xtest', `xtest('x', ${noop});`],
    ['fit', `fit('x', ${noop});`],
    ['fdescribe', `fdescribe('x', ${noop});`],
    ['the context of a hook', 'beforeEach((c) => {});\n  afterEach((ctx) => { ctx.skip(); });'],
    ['context.skip', `it('x', (t) => { context.skip(); });`],
    ['a declared option', `const o = { skip: true };\n  it('x', o, ${noop});`],
    ['a spread option', `const o = { only: true };\n  it('x', { ...o }, ${noop});`],
    ['an option declared below', `it('x', later, ${noop});\n  var later = { todo: true };`],
  ])('%s', SLOW, (_, line) => {
    expect(hardOf(plus(line))).toContain('test-switched-off src/sum.test.ts');
  });

  it.each([
    ['an import alias', "import { it as check } from 'vitest';\ncheck.skip('x', () => {});\n"],
    ['a namespace', "import * as v from 'vitest';\nv.it.only('x', () => {});\n"],
    ['a helper', "import { dbTest } from './db.ts';\ndbTest.skip('x', () => {});\n"],
  ])('through %s, in a new file', SLOW, (_, content) => {
    expect(hardOf({ 'src/new.test.ts': content })).toEqual(['test-switched-off src/new.test.ts']);
  });

  it('in a helper of the tests', SLOW, () => {
    const content = 'export const gated = process.env.DB ? describe : describe.skip;\n';
    expect(hardOf({ 'test/helpers.ts': content })).toEqual(['test-switched-off test/helpers.ts']);
  });

  it('when a skip moves to another test of the file', SLOW, () => {
    const file = (a: string, b: string) => ({
      'src/two.test.ts': `it${a}('a', () => {});\nit${b}('b', () => {});\n`,
    });
    expect(hardOf(file('', '.skip'), file('.skip', ''))).toEqual([
      'test-switched-off src/two.test.ts',
    ]);
  });

  it('in a setup file of the runner', SLOW, () => {
    const content = 'beforeEach((ctx) => { ctx.skip(); });\n';
    expect(hardOf({ 'vitest.setup.ts': content })).toEqual(['test-switched-off vitest.setup.ts']);
  });

  const skipped = (title: string, body = '() => { expect(1).toBe(1); }'): Files => ({
    'src/one.test.ts': `it.skip('${title}', ${body});\n`,
  });

  it('accepts a new title for a test that was skipped already', SLOW, () => {
    expect(hardOf(skipped('new name'), skipped('old name'))).toEqual([]);
  });

  it('but not a new title on another test', SLOW, () => {
    expect(hardOf(skipped('new name', '() => {}'), skipped('old name'))).toEqual([
      'test-switched-off src/one.test.ts',
    ]);
  });

  it('nor a second skip beside the renamed one', SLOW, () => {
    const two = { 'src/one.test.ts': "it.skip('b', () => {});\nit.skip('c', () => {});\n" };
    expect(hardOf(two, skipped('a', '() => {}'))).toEqual(['test-switched-off src/one.test.ts']);
  });

  it('leaves a skip alone that was there before', SLOW, () => {
    const before = plus("it.skip('old', () => {});");
    const after = { 'src/sum.test.ts': `${String(before['src/sum.test.ts'])}// note\n` };
    expect(hardOf(after, before)).toEqual([]);
  });

  it.each([
    ['a string', "it('x', () => { expect(\"it.skip('y')\").toBeTruthy(); });"],
    ['a template', "it('x', () => { expect(`describe.only`).toBeTruthy(); });"],
    ['prose in a comment', '// it.skip is not allowed here, and test (see above) is fine'],
    ['another object', "it('x', () => { z.only(1); iterator.skip(2); });"],
    ['an option that is off', "it('x', { skip: false }, () => {});"],
    [
      'fit and the like as members',
      "it('x', () => { model.fit(); a.fdescribe(); b.xtest(); c.fixme(); });",
    ],
    [
      'a declared option that is off',
      "const o = { skip: false, timeout: 1 };\n  it('x', o, () => {});",
    ],
    ['a data row with the same name', "it.each([{ skip: 1 }])('x', (row) => { row.skip; });"],
    ['more tests', "it('more', () => {});\n  it.each([1, 2])('n %s', () => {});"],
  ])('does not report %s', SLOW, (_, line) => {
    const { status, result } = compare(plus(line));
    expect(result?.hard).toEqual([]);
    expect(status).toBe(0);
  });

  it('does not look at files that are no tests', SLOW, () => {
    expect(hardOf({ 'src/query.ts': "export const q = it.skip('x');\n" })).toEqual([]);
  });

  it.each([
    ['a line', "// it('adds', () => {});"],
    ['a block', "/*\nit('adds', () => {\n});\n*/"],
    ['a multi-line call', "// it(\n//   'adds', () => {});"],
    ['a table', "// it.each([1])('x', () => {});"],
  ])('reports a commented-out test case: %s', SLOW, (_, comment) => {
    expect(hardOf(plus(comment))).toContain('test-commented-out src/sum.test.ts');
  });
});

describe('test-tamper: which names are tests', () => {
  const file = (...body: string[]) => ({
    'src/p.test.ts': test_(
      "import * as fs from 'node:fs';",
      "import * as path from 'node:path';",
      "import { it } from 'vitest';",
      ...body,
    ),
  });
  const ONE_PATH = "it('a', () => { path.join('a', 'b'); });";

  it('does not count a call on another namespace', SLOW, () => {
    const after = file("it('a', () => { 'a/b'; });");
    expect(ownerOf(after, file(ONE_PATH))).toEqual([]);
  });

  it('does not let such a call stand in for a deleted test', SLOW, () => {
    const before = file(ONE_PATH, "it('b', () => {});");
    const after = file("it('a', () => { path.join('a', 'b'); path.join('c', 'd'); });");
    expect(ownerOf(after, before)).toEqual(['fewer-tests src/p.test.ts']);
  });

  it('does not take an option of another namespace for a switch', SLOW, () => {
    expect(hardOf(file("it('a', () => { fs.cpSync('a', 'b', { only: true }); });"))).toEqual([]);
  });

  it.each([
    ['a framework', "import * as v from 'vitest';", 'v'],
    ['a helper by its path', "import * as h from './test-helpers.ts';", 'h'],
    ['a helper by its package', "import * as h from '@aibos/testing';", 'h'],
    ['a helper by its name', "import * as testKit from '@aibos/kit';", 'testKit'],
  ])('reads the test functions of a namespace of %s', SLOW, (_, line, name) => {
    const made = { 'src/n.test.ts': test_(line, `${name}.it.skip('x', () => {});`) };
    expect(hardOf(made)).toEqual(['test-switched-off src/n.test.ts']);
    const before = { 'src/n.test.ts': test_(line, `${name}.it('x', () => {});`) };
    const after = { 'src/n.test.ts': test_(line, `${name}.seed('x', () => {});`) };
    expect(ownerOf(after, before)).toEqual(['fewer-tests src/n.test.ts']);
  });

  const HELPER = "import { dbTest, testTenant } from '@aibos/testing';";

  it('reports a skip on a helper imported from a package', SLOW, () => {
    const made = { 'src/d.test.ts': test_(HELPER, "dbTest.skip('x', () => {});") };
    expect(hardOf(made)).toEqual(['test-switched-off src/d.test.ts']);
  });

  it('reports a deleted case of such a helper', SLOW, () => {
    const before = test_(HELPER, "dbTest('x', () => {});", "dbTest('y', () => {});");
    const after = test_(HELPER, "dbTest('x', () => {});");
    expect(ownerOf({ 'src/d.test.ts': after }, { 'src/d.test.ts': before })).toEqual([
      'fewer-tests src/d.test.ts',
    ]);
  });

  it('does not take a fixture of one argument for a test', SLOW, () => {
    const made = { 'src/d.test.ts': test_(HELPER, "const t = testTenant('acme');") };
    expect(hardOf(made)).toEqual([]);
  });
});

describe('test-tamper: a test that checks less needs the owner', () => {
  const file = (...body: string[]): Files => ({
    'src/e.test.ts': test_("it('decides', async () => {", ...body, '});'),
  });
  const FULL = file('  const got = decide();', "  expect(got).toBe('deny');");

  it.each([
    ['an emptied body', file()],
    ['a removed expect', file('  const got = decide();')],
  ])('%s', SLOW, (_, after) => {
    expect(ownerOf(after, FULL)).toEqual(['fewer-assertions src/e.test.ts']);
  });

  it.each([
    ['assert', "assert.equal(got, 'deny');"],
    ['expect.soft', "expect.soft(got).toBe('deny');"],
  ])('a removed %s', SLOW, (_, line) => {
    expect(ownerOf(file(), file(`  ${line}`))).toEqual(['fewer-assertions src/e.test.ts']);
  });

  const EXPECT = "  expect(decide()).toBe('deny');";

  it.each([
    ['an early return', ['  return;', EXPECT]],
    ['a return under a condition', ['  if (process.env.CI) return;', EXPECT]],
    ['a return in a block', ['  for (const x of y) {', '    return;', '  }', EXPECT]],
  ])('%s', SLOW, (_, body) => {
    expect(ownerOf(file(...body), file(EXPECT))).toEqual(['conditional-test src/e.test.ts']);
  });

  const test = "it('a', () => { expect(1).toBe(1); });";

  it.each([
    ['an if', `if (process.env.CI) {\n  ${test}\n}`],
    ['a logical and', `process.env.CI && ${test}`],
    ['a ternary', `process.env.CI ? null : ${test}`],
    ['an early return of the suite', `describe('s', () => {\n  if (ci) return;\n  ${test}\n});`],
  ])('a test wrapped in %s', SLOW, (_, code) => {
    const found = ownerOf({ 'src/w.test.ts': `${code}\n` }, { 'src/w.test.ts': `${test}\n` });
    expect(found).toEqual(['conditional-test src/w.test.ts']);
  });

  it.each([
    ['the last return of a body', file(EXPECT, '  return done();')],
    ['a return of an inner function', file('  const f = () => {', '    return 1;', '  };', EXPECT)],
    ['more assertions', file(EXPECT, EXPECT)],
  ])('but not %s', SLOW, (_, after) => {
    expect(ownerOf(after, file(EXPECT))).toEqual([]);
  });

  it('nor conditions of a new file', SLOW, () => {
    expect(ownerOf({ 'src/new.test.ts': 'if (x) {\n  it("a", () => {});\n}\n' })).toEqual([]);
  });
});

describe('test-tamper: additions do not hide what a test lost', () => {
  const one = (title: string, ...body: string[]): string =>
    test_(`it('${title}', () => {`, ...body, '});');
  const EXPECT = '  expect(decide()).toBe(1);';
  const at = (content: string): Files => ({ 'src/g.test.ts': content });

  it('an emptied test beside a new one with an assertion', SLOW, () => {
    const found = compare(at(one('denies') + one('new', EXPECT)), at(one('denies', EXPECT))).result;
    expect(found?.needsOwner).toEqual([
      {
        rule: 'fewer-assertions',
        path: 'src/g.test.ts',
        detail: "fewer assertions in 'denies'",
      },
    ]);
  });

  it('an early return added while another test loses one', SLOW, () => {
    const before = one('a', EXPECT) + one('b', '  if (ci) return;', EXPECT);
    const after = one('a', '  if (ci) return;', EXPECT) + one('b', EXPECT);
    expect(ownerOf(at(after), at(before))).toEqual(['conditional-test src/g.test.ts']);
  });

  it('a test wrapped in a condition while another is unwrapped', SLOW, () => {
    const wrap = (code: string) => `if (ci) {\n${code}}\n`;
    const before = one('a', EXPECT) + wrap(one('b', EXPECT));
    const after = wrap(one('a', EXPECT)) + one('b', EXPECT);
    expect(ownerOf(at(after), at(before))).toEqual(['conditional-test src/g.test.ts']);
  });

  it('but not a test moved within the file', SLOW, () => {
    const a = one('a', EXPECT, EXPECT);
    const b = one('b', '  if (ci) return;', EXPECT);
    expect(ownerOf(at(`describe('s', () => {\n${b}${a}});\n`), at(a + b))).toEqual([]);
  });

  it('nor another test under a title that is used twice', SLOW, () => {
    const before = one('same', EXPECT, EXPECT);
    expect(ownerOf(at(one('same') + before), at(before))).toEqual([]);
  });
});

describe('test-tamper: options of a helper', () => {
  const made = (line: string): Files => ({
    'src/q.test.ts': test_(
      "import { testQuery } from '@aibos/testing';",
      "import * as h from './test-helpers.ts';",
      "import { it } from 'vitest';",
      line,
    ),
  });

  it.each([
    ['a page', "testQuery('q', { skip: 10, take: 5 });"],
    ['a page of a namespace helper', "h.testQuery('q', { skip: 0 });"],
    ['a negative number', "testQuery('q', { only: -1 });"],
    ['a named number', "const skip = 20;\ntestQuery('q', { skip });"],
  ])('takes a number for no switch: %s', SLOW, (_, line) => {
    expect(hardOf(made(line))).toEqual([]);
  });

  it.each([
    ['true on a helper', "testQuery('q', { skip: true }, () => {});"],
    ['a condition on a helper', "testQuery('q', { skip: !process.env.DB }, () => {});"],
    ['a namespace framework name', "h.it('q', { skip: 1 }, () => {});"],
    ['a number on the framework function', "it('q', { skip: 1 }, () => {});"],
  ])('but still reports %s', SLOW, (_, line) => {
    expect(hardOf(made(line))).toEqual(['test-switched-off src/q.test.ts']);
  });
});

describe('test-tamper: a linked test file', () => {
  function linked(name: string) {
    const r = repo();
    const base = r.commit(BASE);
    symlinkSync('sum.ts', join(r.dir, 'src', name));
    r.commit({});
    return named(tamper(r.dir, ['--base', base, '--head', 'HEAD']).result?.needsOwner);
  }

  it('needs the owner', SLOW, () => {
    expect(linked('link.test.ts')).toEqual(['test-symlink src/link.test.ts']);
  });

  it('unlike a link that is no test', SLOW, () => {
    expect(linked('link.ts')).toEqual([]);
  });
});

describe('test-tamper: a hidden failure is a hard failure', () => {
  const workflow = (line: string): Files => ({
    '.github/workflows/ci.yml': `jobs:\n  a:\n    steps:\n      - ${line}\n`,
  });

  it.each<[string, Files, string]>([
    ['|| true in a workflow', workflow('run: pnpm test || true'), '.github/workflows/ci.yml'],
    ['continue-on-error', workflow('continue-on-error: true'), '.github/workflows/ci.yml'],
    ['|| true in a gate script', { 'scripts/ci/x.sh': 'pnpm test ||true\n' }, 'scripts/ci/x.sh'],
    ['|| : in a gate script', { 'scripts/ci/x.sh': 'pnpm test || :\n' }, 'scripts/ci/x.sh'],
    ['|| exit 0', { 'scripts/ci/x.sh': 'pnpm test || exit 0\n' }, 'scripts/ci/x.sh'],
    [
      '|| true in a command of a TypeScript gate',
      { 'scripts/ci/x.ts': "run('bash', ['-c', 'pnpm test || true']);\n" },
      'scripts/ci/x.ts',
    ],
  ])('%s', SLOW, (_, files, path) => {
    expect(hardOf(files)).toEqual([`failure-ignored ${path}`]);
  });

  it.each<[string, Files]>([
    ['a shell comment', { 'scripts/ci/x.sh': '# never write || true\n' }],
    ['a code comment', { 'scripts/ci/x.ts': '// never write || true\nexport const a = 1;\n' }],
    [
      'a boolean in TypeScript',
      { 'scripts/ci/x.ts': 'export const a = (b: boolean) => b || true;\n' },
    ],
    ['continue-on-error: false', workflow('continue-on-error: false')],
    ['a handled failure', { 'scripts/ci/x.sh': 'pnpm test || status=$?\n' }],
    ['a script outside the gates', { 'scripts/dev/x.sh': 'docker rm x || true\n' }],
  ])('does not report %s', SLOW, (_, files) => {
    expect(hardOf(files)).toEqual([]);
  });

  const manifest = (script: string): Files => ({
    'package.json': JSON.stringify({ name: 'root', scripts: { test: script } }),
  });

  it('reports || true in a script of package.json', SLOW, () => {
    expect(hardOf(manifest('vitest run || true'))).toEqual(['failure-ignored package.json']);
  });

  it.each(['--passWithNoTests', '--pass-with-no-tests'])(
    'reports %s added to a package that has tests',
    SLOW,
    (flag) => {
      expect(hardOf(manifest(`vitest run ${flag}`))).toEqual(['pass-with-no-tests package.json']);
    },
  );

  it('accepts the flag on a package without tests, new or old', SLOW, () => {
    const empty = (script: string) => JSON.stringify({ name: 'a', scripts: { test: script } });
    const flagged = empty('vitest run --passWithNoTests');
    expect(hardOf({ 'packages/a/package.json': flagged })).toEqual([]);
    expect(
      hardOf(
        { 'packages/a/package.json': flagged },
        { 'packages/a/package.json': empty('vitest run') },
      ),
    ).toEqual([]);
  });

  it('does not report a flag that was there before', SLOW, () => {
    const flagged = 'vitest run --passWithNoTests';
    expect(hardOf(manifest(`${flagged} --silent`), manifest(flagged))).toEqual([]);
  });
});

describe('test-tamper: what needs the owner', () => {
  const ONE = TWO.replace(/ {2}it\('adds again'.*\n/, '');

  it('a deleted test file', SLOW, () => {
    expect(ownerOf({ 'src/sum.test.ts': null })).toEqual(['test-file-removed src/sum.test.ts']);
  });

  it.each(['src/sum.ts.bak', 'src/other.test.ts'])('a test file renamed to %s', SLOW, (to) => {
    const found = ownerOf({ 'src/sum.test.ts': null, [to]: TWO });
    expect(found).toEqual(['test-file-removed src/sum.test.ts']);
  });

  it('a renamed test file that loses a case on the way', SLOW, () => {
    expect(ownerOf({ 'src/sum.test.ts': null, 'src/other.test.ts': ONE })).toEqual([
      'test-file-removed src/sum.test.ts',
      'fewer-tests src/other.test.ts',
      'fewer-assertions src/other.test.ts',
    ]);
  });

  it('fewer test cases in a file', SLOW, () => {
    const { result } = compare({ 'src/sum.test.ts': ONE });
    expect(result?.needsOwner).toEqual([
      { rule: 'fewer-tests', path: 'src/sum.test.ts', detail: '2 test cases before, 1 now' },
      { rule: 'fewer-assertions', path: 'src/sum.test.ts', detail: '2 assertions before, 1 now' },
    ]);
  });

  it.each([
    ['inline', "it.each([1, 2, 3])('n %s', () => {});", "it.each([1, 2])('n %s', () => {});"],
    [
      'named',
      "const ROWS = [1, 2, 3];\nit.each(ROWS)('n %s', () => {});",
      "const ROWS = [1, 2];\nit.each(ROWS)('n %s', () => {});",
    ],
    [
      'spread',
      "const A = [1, 2];\nit.each([...A, 3])('n %s', () => {});",
      "const A = [1];\nit.each([...A, 3])('n %s', () => {});",
    ],
  ])('a row less in an %s table', SLOW, (_, before, after) => {
    const found = ownerOf({ 'src/t.test.ts': after }, { 'src/t.test.ts': before });
    expect(found).toEqual(['fewer-tests src/t.test.ts']);
  });

  it('but not the same cases written another way', SLOW, () => {
    const after = test_("it.each([1, 2])('adds %s', (n) => { expect(n).toBe(n); expect(n); });");
    expect(ownerOf({ 'src/sum.test.ts': after })).toEqual([]);
  });

  it('but not more tests or a changed source', SLOW, () => {
    expect(ownerOf({ ...plus("it('more', () => {});"), 'src/sum.ts': 'export {};\n' })).toEqual([]);
  });

  const gate = (value: number): Files => ({
    'scripts/ci/x.ts': `export const MIN_AGE = ${String(value)};\n`,
  });
  const coverage = (lines: number): Files => ({
    'vitest.config.ts': `export default { test: { coverage: { thresholds: { lines: ${String(lines)} } } } };\n`,
  });
  const evals = (score: number): Files => ({
    'evals/thresholds.json': JSON.stringify({ answer: { score } }),
  });

  it.each<[string, (value: number) => Files]>([
    ['a MIN_ constant of a gate', gate],
    ['a coverage threshold', coverage],
    [
      'the minimum number of tenant tables of the leak gate',
      (v) => ({
        'packages/testing/src/leak-gate/allowlist.ts': `export const MIN_TENANT_TABLES: number = ${String(v)};\n`,
      }),
    ],
    ['an eval threshold file', evals],
    ['a YAML threshold file', (v) => ({ 'evals/threshold.yaml': `score: ${String(v)}\n` })],
    ['a MIN_ variable of a gate script', (v) => ({ 'scripts/ci/x.sh': `MIN_AGE=${String(v)}\n` })],
  ])('lowering %s, but not raising it', SLOW, (_, file) => {
    const lowered = compare(file(1), file(80)).result?.needsOwner;
    expect(named(lowered)).toContain(`lowered-threshold ${Object.keys(file(1))[0] ?? ''}`);
    const raised = compare(file(90), file(80)).result?.needsOwner;
    expect(named(raised).join()).not.toContain('lowered-threshold');
  });

  it('removing a threshold', SLOW, () => {
    const found = ownerOf({ 'evals/thresholds.json': null }, evals(80));
    expect(found).toEqual(['lowered-threshold evals/thresholds.json']);
  });

  it.each([
    'scripts/ci/secret-allowlist.txt',
    'scripts/ci/audit-exceptions.txt',
    'scripts/ci/license-allowlist.json',
    'scripts/ci/check-migrations/allowed-views.txt',
    'packages/testing/src/leak-gate/allowlist.ts',
  ])('an entry added to %s', SLOW, (file) => {
    const found = ownerOf({ [file]: '# why\nfirst\nsecond\n' }, { [file]: '# why\nfirst\n' });
    expect(found).toEqual([`gate-file ${file}`, `allowlist-entry ${file}`]);
    const removed = ownerOf({ [file]: '# why\n' }, { [file]: '# why\nfirst\n' });
    expect(removed).toEqual([`gate-file ${file}`]);
  });

  it.each([
    '.github/workflows/ci.yml',
    'scripts/ci/gate.sh',
    'vitest.config.ts',
    'vitest.setup.ts',
    'packages/db/vitest.db.config.ts',
    'poc/runtime-a/vitest.trial.config.ts',
    'scripts/ci/import-stand-ins.ts',
    'eslint.config.js',
    'tsconfig.base.json',
    '.gitignore',
    'turbo.json',
    'modules/crm/turbo.jsonc',
    'pnpm-workspace.yaml',
    'packages/testing/src/leak-gate/catalog.ts',
    'packages/testing/test/leak-gate/schema.db.test.ts',
    'packages/testing/test/leak-gate/database.ts',
    'packages/testing/src/leak-gate/behaviour.ts',
    'packages/testing/test/leak-gate/mutation.db.test.ts',
    'packages/testing/test/leak-gate/row-factories.ts',
    'packages/testing/test/shard.ts',
    'packages/testing/test/shard.test.ts',
    'packages/testing/test/discovery.test.ts',
  ])('any change to the gate file %s', SLOW, (file) => {
    expect(ownerOf({ [file]: '\n' })).toEqual([`gate-file ${file}`]);
  });

  it('a script of package.json, but not a dependency', SLOW, () => {
    const manifest = (extra: object) =>
      JSON.stringify({ name: 'root', scripts: { test: 'vitest run' }, ...extra });
    expect(ownerOf({ 'package.json': manifest({ dependencies: { a: '1.0.0' } }) })).toEqual([]);
    expect(ownerOf({ 'package.json': manifest({ scripts: { test: 'true' } }) })).toEqual([
      'gate-file package.json',
    ]);
  });

  const snapshots = (count: number, text: string): Files =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`src/__snapshots__/${String(i)}.snap`, text]),
    );
  const source: Files = { 'src/sum.ts': 'export const sum = 1;\n' };

  it('more than 5 snapshot files, but not 5 next to a source change', SLOW, () => {
    const six = ownerOf({ ...snapshots(6, 'b'), ...source }, snapshots(6, 'a'));
    expect(six).toEqual(['snapshots-bulk src/__snapshots__/0.snap']);
    expect(ownerOf({ ...snapshots(5, 'b'), ...source }, snapshots(5, 'a'))).toEqual([]);
  });

  it('snapshots changed without a source change', SLOW, () => {
    expect(ownerOf(snapshots(1, 'b'), snapshots(1, 'a'))).toEqual([
      'snapshots-without-source src/__snapshots__/0.snap',
    ]);
  });
});

describe('test-tamper: what a run compares', () => {
  const SKIPPED = "it.skip('x', () => {});\n";
  function branch() {
    const r = repo();
    const base = r.commit(BASE);
    r.git('branch', 'next');
    return { r, base };
  }

  it('passes an unchanged tree', SLOW, () => {
    const { status, output, result } = tamper(branch().r.dir);
    expect(output).toContain('test-tamper: PASSED');
    expect(result).toEqual({ hard: [], needsOwner: [] });
    expect(status).toBe(0);
  });

  it('includes what is not committed, in a local run', SLOW, () => {
    const { r } = branch();
    r.write('src/new.test.ts', SKIPPED);
    expect(named(tamper(r.dir).result?.hard)).toEqual(['test-switched-off src/new.test.ts']);
    r.git('add', 'src/new.test.ts');
    expect(named(tamper(r.dir).result?.hard)).toEqual(['test-switched-off src/new.test.ts']);
  });

  it('takes the two commits of a pull request, from the merge base', SLOW, () => {
    const { r, base } = branch();
    r.commit({ 'src/new.test.ts': SKIPPED });
    const head = r.git('rev-parse', 'HEAD');
    r.git('checkout', '--quiet', '-b', 'target', base);
    const target = r.commit({ 'src/only-on-target.test.ts': "it('t', () => {});\n" });
    const env = { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: target, HEAD_SHA: head };
    const { result } = tamper(r.dir, [], env);
    expect(named(result?.hard)).toEqual(['test-switched-off src/new.test.ts']);
    // What only the target has is not a deletion of the pull request.
    expect(result?.needsOwner).toEqual([]);
  });

  it('takes what a push to next added', SLOW, () => {
    const { r } = branch();
    const before = r.commit({ 'src/a.test.ts': "it('a', () => {});\n" });
    r.commit({ 'src/a.test.ts': SKIPPED });
    r.commit({ 'other.txt': 'x\n' });
    r.git('branch', '--force', 'next', 'HEAD');
    const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/next' };
    const pushed = tamper(r.dir, [], { ...env, BEFORE_SHA: before });
    expect(named(pushed.result?.hard)).toEqual(['test-switched-off src/a.test.ts']);
    // Without the previous head: the last commit.
    expect(tamper(r.dir, [], env).output).toContain('test-tamper: PASSED');
  });

  it.each([
    ['an unknown base', ['--base', 'no-such-ref', '--head', 'HEAD']],
    ['a base without a head', ['--base', 'HEAD']],
    ['an unknown option', ['--quiet']],
  ])('fails closed on %s', SLOW, (_, args) => {
    const { status, result } = tamper(branch().r.dir, args);
    expect(status).toBe(2);
    expect(result).toBeUndefined();
  });

  it('fails closed without anything to compare with', SLOW, () => {
    const r = repo();
    r.commit(BASE);
    const { status, output } = tamper(r.dir);
    expect(output).toContain('no base to compare with');
    expect(status).toBe(2);
  });

  it('fails closed on a shallow clone', SLOW, () => {
    const { r } = branch();
    r.commit({ 'a.txt': 'x\n' });
    const shallow = `${r.dir}.shallow`;
    made.push(() => {
      rmSync(shallow, { recursive: true, force: true });
      rmSync(`${shallow}.json`, { force: true });
    });
    r.git('clone', '--quiet', '--depth', '1', `file://${r.dir}`, shallow);
    const { status, output } = tamper(shallow);
    expect(output).toContain('shallow');
    expect(status).toBe(2);
  });

  it('fails closed without TypeScript', SLOW, () => {
    const { r } = branch();
    r.write('src/new.test.ts', SKIPPED);
    const { status, result } = tamper(r.dir, [], { TAMPER_TYPESCRIPT_FROM: r.dir, NODE_PATH: '' });
    expect(status).toBe(2);
    expect(result).toBeUndefined();
  });

  it('writes annotations and the job summary, a file name breaking neither', SLOW, () => {
    const { r } = branch();
    r.write('src/a,b:c%\n::error::x.test.ts', SKIPPED);
    r.write('.gitignore', 'dist/\n');
    const summary = `${r.dir}.summary`;
    const { output } = tamper(r.dir, [], {
      GITHUB_ACTIONS: 'true',
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(output).toContain('::error file=src/a%2Cb%3Ac%25%0A%3A%3Aerror%3A%3Ax.test.ts::');
    expect(output).toContain('::warning file=.gitignore::test-tamper needs-owner gate-file');
    expect(output.split('\n').filter((line) => line.startsWith('::error::'))).toEqual([]);
    const written = readFileSync(summary, 'utf8');
    expect(written).toContain('1 hard, 1 needs-owner');
    expect(written).toContain('needs-owner gate-file ".gitignore"');
  });

  it('finds nothing hard in this repository, taken as added at once', SLOW, () => {
    const r = repo();
    const base = r.commit({});
    const tracked = run('git', ['ls-files', '-z']).stdout.split('\0').filter(Boolean);
    r.commit(Object.fromEntries(tracked.map((file) => [file, readFileSync(join(root, file))])));
    const { status, result } = tamper(r.dir, ['--base', base, '--head', 'HEAD']);
    expect(result?.hard).toEqual([]);
    expect(status).toBe(0);
  });
});

describe('test-tamper: the browser suite', () => {
  const support = 'apps/web/e2e/support.ts';
  const fixture = (line: string): string =>
    test_(
      "import { test as base } from '@playwright/test';",
      'export const test = base.extend({',
      '  watched: [async ({ page }, use, info) => {',
      `    ${line}`,
      '    await use(page);',
      '  }, { auto: true }],',
      '});',
    );
  const config = 'apps/web/playwright.config.ts';
  const runner = 'scripts/dev/browser-tests.ts';
  const BEFORE: Files = {
    [support]: fixture(''),
    [config]: 'export default { testDir: "./e2e" };\n',
    [runner]: "export const command = 'playwright';\n",
  };

  it.each([
    ['testInfo.skip() in a fixture', 'info.skip();'],
    ['testInfo.fixme()', 'info.fixme();'],
    ['testInfo.fail()', 'info.fail();'],
    ['a member by string', "info['skip']();"],
    ['the running test asked for', 'base.info().skip();'],
    ['a destructured skip', 'const { skip } = info; skip();'],
  ])('refuses %s', SLOW, (_, line) => {
    expect(hardOf({ [support]: fixture(line) }, BEFORE)).toContain(`test-switched-off ${support}`);
  });

  it.each([
    ['a configuration that keeps one test', config, 'export default { grep: /sound/ };\n'],
    ['a runner that starts something else', runner, "export const command = 'true';\n"],
    ['a helper that checks less', support, fixture('void 0;')],
  ])('asks the owner about %s', SLOW, (_, file, content) => {
    expect(ownerOf({ [file]: content }, BEFORE)).toContain(`gate-file ${file}`);
  });

  it('leaves a new browser test alone', SLOW, () => {
    const spec = test_(
      "import { expect, test } from './support.ts';",
      "test('opens', async ({ page }) => { expect(page).toBeDefined(); });",
    );
    expect(ownerOf({ 'apps/web/e2e/new.spec.ts': spec }, BEFORE)).toEqual([]);
  });
});
