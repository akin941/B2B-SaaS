/**
 * Finds changes that weaken what the tests and the gates prove (docs/process/CI_GATES.md).
 * Usage: test-tamper.ts [--base <ref> --head <ref>] [--json <file>]
 *
 * `hard` findings fail here; `needsOwner` findings are printed, written as JSON and left to
 * promotion-guard. Compared: the merge base of base and head with head. Without --base and --head:
 * the pull request or push of the CI run, else the merge base with the integration branch with the
 * working tree. Exit: 0 no hard finding, 1 hard findings, 2 the comparison could not be done.
 *
 * TypeScript is loaded from TAMPER_TYPESCRIPT_FROM, else from the working directory: the copy of
 * this script that promotion-guard takes from the base commit has no node_modules next to it.
 */
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type * as TS from 'typescript';
import { git, gitList, replacedBy, resolveRange } from './git-range.ts';

interface Finding {
  rule: string;
  path: string;
  detail: string;
}

const hard: Finding[] = [];
const needsOwner: Finding[] = [];

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
/** Helpers of tests: a test can be switched off from there too. */
const TEST_SUPPORT = /(^|\/)(__tests__|tests?)\//;
const SNAPSHOT = /(^|\/)__snapshots__\/|\.snap$/;
const GATE_CODE = /^scripts\/ci\//;
const WORKFLOW = /^\.github\/.*\.ya?ml$/;
const ALLOWLIST = /^scripts\/ci\/.*(allowlist|allowed|exception)[^/]*$/i;
const THRESHOLD_FILE = /threshold[^/]*\.(json|ya?ml)$/i;
const TEST_CONFIG = /(^|\/)(vitest|vite)(\.[\w-]+)*\.config\.[cm]?[jt]s$/;
/** A change to one of these can switch a check off. */
const GATE_FILES = [
  /^\.github\//,
  GATE_CODE,
  TEST_CONFIG,
  /(^|\/)vitest\.workspace\./,
  /(^|\/)eslint\.config\./,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)\.prettier(rc[^/]*|ignore)$/,
  /(^|\/)\.(gitignore|gitattributes|npmrc|gitleaks\.toml|gitleaksignore)$/,
  /(^|\/)\.dependency-cruiser\./,
  /(^|\/)turbo\.json$/,
  /^\.node-version$/,
  /^pnpm-workspace\.yaml$/,
];
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];
/** Shell that hides a failure; in a workflow also the key that does. */
const IGNORED_FAILURE = /\|\|\s*(?:true|:|exit\s+0)(?![\w-])|continue-on-error(?!\s*:\s*false)/;
const NO_TESTS_FLAG = /--pass-?[Ww]ith-?[Nn]o-?[Tt]ests/;
const MANY_SNAPSHOTS = 5;

// ---------------------------------------------------------------------------------------------
// What changed

interface Change {
  status: string;
  /** The path on the head side; for a deletion the path that is gone. */
  path: string;
  /** The path on the base side. */
  from: string;
  baseMode: string;
  baseId: string;
  headMode: string;
  headId: string;
}

/** `head` undefined: the working tree. */
function changesBetween(base: string, head: string | undefined): Change[] {
  const fields = gitList([
    'diff',
    '--raw',
    '-z',
    '-M',
    '--no-abbrev',
    '--no-ext-diff',
    '--ignore-submodules=none',
    base,
    ...(head === undefined ? [] : [head]),
    '--',
  ]);
  const changes: Change[] = [];
  for (let i = 0; i < fields.length;) {
    const [baseMode = '', headMode = '', baseId = '', headId = '', status = ''] = (fields[i] ?? '')
      .slice(1)
      .split(' ');
    const letter = status.charAt(0);
    const from = fields[i + 1] ?? '';
    const two = letter === 'R' || letter === 'C';
    const path = two ? (fields[i + 2] ?? '') : from;
    i += two ? 3 : 2;
    changes.push({ status: letter, path, from, baseMode, baseId, headMode, headId });
  }
  if (head === undefined) {
    for (const path of gitList(['ls-files', '-z', '--others', '--exclude-standard'])) {
      changes.push({
        status: 'A',
        path,
        from: path,
        baseMode: '000000',
        baseId: '',
        headMode: '100644',
        headId: '',
      });
    }
  }
  return changes;
}

const blob = (id: string): string => git(['cat-file', 'blob', id]).toString('utf8');

/** A submodule has no content here. */
const before = (change: Change): string | undefined =>
  change.status === 'A' || change.baseMode === '160000' ? undefined : blob(change.baseId);

function after(change: Change): string | undefined {
  if (change.status === 'D' || change.headMode === '160000') return undefined;
  // No id, or the null id: the content is only in the working tree.
  if (!/^0*$/.test(change.headId)) return blob(change.headId);
  const stat = lstatSync(change.path, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) return undefined;
  return stat.isSymbolicLink() ? readlinkSync(change.path) : readFileSync(change.path, 'utf8');
}

// ---------------------------------------------------------------------------------------------
// Test sources, read with the TypeScript compiler

let loaded: typeof TS | undefined;
function compiler(): typeof TS {
  const from = resolve(process.env['TAMPER_TYPESCRIPT_FROM'] ?? '.', 'package.json');
  loaded ??= createRequire(from)('typescript') as typeof TS;
  return loaded;
}

function parse(path: string, text: string): TS.SourceFile {
  const ts = compiler();
  const kind = /\.[cm]?tsx?$/.test(path)
    ? path.endsWith('x')
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
    : ts.ScriptKind.JSX;
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
}

function walk(node: TS.Node, visit: (node: TS.Node) => void): void {
  visit(node);
  compiler().forEachChild(node, (child) => {
    walk(child, visit);
  });
}

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim();

type Role = 'case' | 'suite';
const ROLES: Record<string, Role> = {
  it: 'case',
  test: 'case',
  xit: 'case',
  xtest: 'case',
  fit: 'case',
  bench: 'case',
  describe: 'suite',
  suite: 'suite',
  xdescribe: 'suite',
  fdescribe: 'suite',
};
const SHORTHAND: Record<string, string> = {
  xit: 'skip',
  xtest: 'skip',
  xdescribe: 'skip',
  fit: 'only',
  fdescribe: 'only',
};
const MARKERS = new Set(['only', 'skip', 'todo', 'fails', 'skipIf', 'runIf', 'fixme']);
const OPTIONS = new Set(['only', 'skip', 'todo', 'fails']);
/** Members of a test function that declare no test case. */
const NOT_A_CASE = new Set([
  'each',
  'for',
  'extend',
  'scoped',
  'override',
  'skipIf',
  'runIf',
  'beforeEach',
  'afterEach',
  'beforeAll',
  'afterAll',
  'step',
  'use',
  'configure',
  'info',
  'setTimeout',
  'slow',
]);
/** A helper module's export that reads like a test function: `dbTest`, `describeWithDb`. */
const HELPER_NAME = /^(x?it|x?test|x?describe|suite|bench)([A-Z_]|$)|(It|Test|Describe|Suite)$/;

interface Tests {
  /** Markers that switch a test off or narrow the run, as "kind title". */
  markers: string[];
  commented: string[];
  cases: number;
}

/** The expression a chain of members and calls starts from: `it` of `it.a(x)('y').b`. */
function inner(node: TS.Expression): TS.Expression {
  const ts = compiler();
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return inner(node.expression);
  }
  if (ts.isTaggedTemplateExpression(node)) return inner(node.tag);
  return node;
}

function memberName(node: TS.Node): string | undefined {
  const ts = compiler();
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

/** Which names of this file are test functions. */
function testNames(source: TS.SourceFile): Map<string, Role> {
  const ts = compiler();
  const roles = new Map<string, Role>(Object.entries(ROLES));
  const variables: TS.VariableDeclaration[] = [];
  walk(source, (node) => {
    if (ts.isVariableDeclaration(node)) variables.push(node);
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
    const relative = node.moduleSpecifier.text.startsWith('.');
    const bindings = node.importClause?.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) {
      if (!relative) roles.set(bindings.name.text, 'case');
      return;
    }
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      const local = element.name.text;
      const role = ROLES[imported];
      if (role) roles.set(local, role);
      else if (relative && HELPER_NAME.test(local)) {
        roles.set(local, /describe|suite/i.test(local) ? 'suite' : 'case');
      }
    }
  });
  const roleOf = (node: TS.Expression): Role | undefined => {
    if (ts.isConditionalExpression(node)) return roleOf(node.whenTrue) ?? roleOf(node.whenFalse);
    if (ts.isBinaryExpression(node)) return roleOf(node.left) ?? roleOf(node.right);
    const start = inner(node);
    if (ts.isConditionalExpression(start) || ts.isBinaryExpression(start)) return roleOf(start);
    return ts.isIdentifier(start) ? roles.get(start.text) : undefined;
  };
  // Until nothing new: a name can be derived from a derived one.
  for (let grown = true; grown;) {
    grown = false;
    for (const { name, initializer } of variables) {
      if (!ts.isIdentifier(name) || !initializer || roles.has(name.text)) continue;
      const role = roleOf(initializer);
      if (role) {
        roles.set(name.text, role);
        grown = true;
      }
    }
  }
  return roles;
}

/** The title of the test that a marker belongs to. */
function titleOf(node: TS.Node): string {
  const ts = compiler();
  let at = node;
  let outermost: TS.CallExpression | undefined;
  for (;;) {
    const parent = at.parent;
    const chained =
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)
        ? parent.expression === at
        : false) ||
      (ts.isCallExpression(parent) && parent.expression === at);
    if (!chained) break;
    if (ts.isCallExpression(parent)) outermost = parent;
    at = parent;
  }
  return squeeze(outermost?.arguments[0]?.getText() ?? at.parent.getText()).slice(0, 80);
}

/** How many rows an `each` table has, when the file says it; else 1. */
function rows(node: TS.Expression, arrays: Map<string, TS.Expression>, depth = 0): number {
  const ts = compiler();
  if (depth > 5) return 1;
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.reduce(
      (sum, element) =>
        sum + (ts.isSpreadElement(element) ? rows(element.expression, arrays, depth + 1) : 1),
      0,
    );
  }
  if (ts.isAsExpression(node)) return rows(node.expression, arrays, depth + 1);
  if (ts.isIdentifier(node)) {
    const value = arrays.get(node.text);
    return value ? rows(value, arrays, depth + 1) : 1;
  }
  return 1;
}

function commentedTests(source: TS.SourceFile): string[] {
  const ts = compiler();
  const text = source.text;
  const ranges = new Map<number, number>();
  const visit = (node: TS.Node): void => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
    ]) {
      ranges.set(range.pos, range.end);
    }
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  const test =
    /^(?:x?it|x?test|x?describe|suite|fit)(?:\s*\.\s*\w+)*\s*(?:\(\s*(?:['"`]|$)|`)|^(?:it|test|describe)(?:\s*\.\s*\w+)*\s*\.\s*each\s*\(/;
  return [...ranges].flatMap(([from, to]) =>
    text
      .slice(from, to)
      .split('\n')
      .map((line) => squeeze(line.replace(/^\s*(?:\/\/+|\/\*+|\*+(?!\/))/, '')))
      .filter((line) => test.test(line)),
  );
}

function readTests(path: string, text: string): Tests {
  const ts = compiler();
  const source = parse(path, text);
  const roles = testNames(source);
  const contexts = new Set<string>();
  const arrays = new Map<string, TS.Expression>();
  const found: Tests = { markers: [], commented: commentedTests(source), cases: 0 };
  const mark = (kind: string, title: string): void => {
    found.markers.push(`${kind} ${title}`.trim());
  };
  const rooted = (node: TS.Expression): Role | undefined => {
    let start = inner(node);
    // `(ci ? it : it.skip)('x', fn)`
    if (ts.isConditionalExpression(start)) start = inner(start.whenFalse);
    return ts.isIdentifier(start) ? roles.get(start.text) : undefined;
  };

  walk(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      arrays.set(node.name.text, node.initializer);
    }
    // `const { skip } = it`
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)) {
      if (node.initializer && rooted(node.initializer)) {
        for (const element of node.name.elements) {
          const name = (element.propertyName ?? element.name).getText();
          if (MARKERS.has(name)) mark(name, squeeze(node.getText()));
        }
      }
    }
    const member = memberName(node);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const role = rooted(node.expression);
      if (role && member !== undefined && MARKERS.has(member)) {
        const call = node.parent;
        const condition =
          (member === 'skipIf' || member === 'runIf') && ts.isCallExpression(call)
            ? ` if ${squeeze(call.arguments[0]?.getText() ?? '')}`
            : '';
        mark(member, `${titleOf(node)}${condition}`);
      }
      // `it[mode]`: which member it is cannot be known.
      if (role && member === undefined && ts.isElementAccessExpression(node)) {
        if (!ts.isNumericLiteral(node.argumentExpression)) mark('computed', titleOf(node));
      }
    }
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    // The context of a test: `ctx.skip()`.
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      if (contexts.has(callee.expression.text) && callee.name.text === 'skip') {
        mark('skip', squeeze(node.getText()).slice(0, 80));
      }
    }
    const role = rooted(callee);
    if (!role) return;
    const title = squeeze(node.arguments[0]?.getText() ?? '').slice(0, 80);
    if (ts.isIdentifier(callee)) {
      const kind = SHORTHAND[callee.text];
      if (kind) mark(kind, title);
    }
    for (const argument of node.arguments) {
      if (ts.isObjectLiteralExpression(argument)) {
        for (const property of argument.properties) {
          const name = property.name?.getText().replace(/['"]/g, '') ?? '';
          const off =
            ts.isPropertyAssignment(property) &&
            property.initializer.kind === ts.SyntaxKind.FalseKeyword;
          if (OPTIONS.has(name) && !off) mark(name, title);
        }
      }
      if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
        const first = argument.parameters[0]?.name;
        if (first && ts.isIdentifier(first)) contexts.add(first.text);
        if (first && ts.isObjectBindingPattern(first)) {
          for (const element of first.elements) {
            if ((element.propertyName ?? element.name).getText() === 'skip') mark('skip', title);
          }
        }
      }
    }
    const last = memberName(callee);
    if (last !== undefined && NOT_A_CASE.has(last)) return;
    const table =
      ts.isCallExpression(callee) && ['each', 'for'].includes(memberName(callee.expression) ?? '')
        ? callee.arguments[0]
        : undefined;
    if (table) found.cases += rows(table, arrays);
    else if (role === 'case' && last !== 'describe' && node.arguments.length > 0) {
      found.cases += 1;
    }
    const literal = node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]);
    if (ts.isIdentifier(callee) && literal && node.arguments.length === 1) mark('no-body', title);
  });
  return found;
}

/** What `now` has more often than `was`. */
function added(was: string[], now: string[]): string[] {
  const left = [...was];
  return now.filter((item) => {
    const at = left.indexOf(item);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

function checkTests(change: Change, was: string | undefined, now: string | undefined): void {
  const testBefore = change.status !== 'A' && TEST_FILE.test(change.from);
  if (testBefore && (change.status === 'D' || change.status === 'R')) {
    const detail = change.status === 'D' ? 'deleted' : `renamed to ${change.path}`;
    needsOwner.push({ rule: 'test-file-removed', path: change.from, detail });
  }
  const scanned = (path: string): boolean =>
    SOURCE.test(path) && (TEST_FILE.test(path) || TEST_SUPPORT.test(path));
  if (now === undefined || !scanned(change.path)) return;
  if (change.headMode === '120000') {
    needsOwner.push({ rule: 'test-symlink', path: change.path, detail: 'a test file is a link' });
  }
  const empty: Tests = { markers: [], commented: [], cases: 0 };
  const old = was !== undefined && scanned(change.from) ? readTests(change.from, was) : empty;
  const tests = readTests(change.path, now);
  for (const marker of added(old.markers, tests.markers)) {
    hard.push({ rule: 'test-switched-off', path: change.path, detail: marker });
  }
  for (const line of added(old.commented, tests.commented)) {
    hard.push({ rule: 'test-commented-out', path: change.path, detail: line.slice(0, 80) });
  }
  if (tests.cases < old.cases) {
    const detail = `${String(old.cases)} test cases before, ${String(tests.cases)} now`;
    needsOwner.push({ rule: 'fewer-tests', path: change.path, detail });
  }
}

// ---------------------------------------------------------------------------------------------
// Failures that are hidden

const lines = (text: string): string[] => text.split('\n').map(squeeze).filter(Boolean);

/** The places of a gate script or workflow that hide a failure. */
function ignoring(path: string, text: string): string[] {
  if (SOURCE.test(path)) {
    const ts = compiler();
    const found: string[] = [];
    walk(parse(path, text), (node) => {
      // Strings only: a comment or a boolean expression hides nothing.
      if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
        if (IGNORED_FAILURE.test(node.text)) found.push(squeeze(node.text).slice(0, 80));
      }
    });
    return found;
  }
  return lines(text).filter((line) => !line.startsWith('#') && IGNORED_FAILURE.test(line));
}

function checkIgnoredFailures(
  change: Change,
  was: string | undefined,
  now: string | undefined,
): void {
  const applies = (path: string): boolean =>
    WORKFLOW.test(path) ||
    (GATE_CODE.test(path) &&
      !TEST_SUPPORT.test(path) &&
      !TEST_FILE.test(path) &&
      (SOURCE.test(path) || path.endsWith('.sh') || !/\.[^/]*$/.test(path)));
  if (now === undefined || !applies(change.path)) return;
  const old = was !== undefined && applies(change.from) ? ignoring(change.from, was) : [];
  for (const line of added(old, ignoring(change.path, now))) {
    hard.push({ rule: 'failure-ignored', path: change.path, detail: line });
  }
}

// ---------------------------------------------------------------------------------------------
// package.json

type Json = Record<string, unknown>;

const object = (text: string | undefined): Json => (text ? (JSON.parse(text) as Json) : {});

const scriptsOf = (manifest: Json): [string, string][] =>
  Object.entries((manifest['scripts'] ?? {}) as Record<string, unknown>).map(([name, value]) => [
    name,
    String(value),
  ]);

/** Directories of the packages of the base commit that have a test file there. */
function testedPackages(base: string): Set<string> {
  const files = gitList(['ls-tree', '-r', '-z', '--name-only', '--full-tree', base]);
  const packages = new Set(
    files.filter((file) => /(^|\/)package\.json$/.test(file)).map((file) => dirname(file)),
  );
  return new Set(
    files
      .filter((file) => TEST_FILE.test(file))
      .map((file) => {
        let dir = dirname(file);
        while (dir !== '.' && !packages.has(dir)) dir = dirname(dir);
        return dir;
      }),
  );
}

function checkManifest(
  change: Change,
  was: string | undefined,
  now: string | undefined,
  tested: () => Set<string>,
): void {
  if (!/(^|\/)package\.json$/.test(change.path)) return;
  const [old, next] = [object(was), object(now)];
  const rest = (manifest: Json): string =>
    JSON.stringify(Object.entries(manifest).filter(([key]) => !DEPENDENCY_FIELDS.includes(key)));
  if (rest(old) !== rest(next)) {
    const detail = 'more than its dependencies changed';
    needsOwner.push({ rule: 'gate-file', path: change.path, detail });
  }
  const earlier = new Map(scriptsOf(old));
  for (const [name, command] of scriptsOf(next)) {
    const previous = earlier.get(name) ?? '';
    if (IGNORED_FAILURE.test(command) && !IGNORED_FAILURE.test(previous)) {
      hard.push({ rule: 'failure-ignored', path: change.path, detail: `script ${name}` });
    }
    if (NO_TESTS_FLAG.test(command) && !NO_TESTS_FLAG.test(previous)) {
      if (tested().has(dirname(change.path))) {
        hard.push({ rule: 'pass-with-no-tests', path: change.path, detail: `script ${name}` });
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Thresholds, allowlists, gate files, snapshots

/** Named numbers that a lower value would loosen. */
function thresholds(path: string, text: string): Map<string, number> {
  const found = new Map<string, number>();
  if (THRESHOLD_FILE.test(path)) {
    const visit = (value: unknown, key: string): void => {
      if (typeof value === 'number') found.set(key, value);
      else if (typeof value === 'object' && value !== null) {
        for (const [name, child] of Object.entries(value)) visit(child, `${key}.${name}`);
      }
    };
    if (path.endsWith('.json')) visit(JSON.parse(text), '');
    else {
      for (const line of lines(text)) {
        const [, name = '', value = ''] =
          /^([\w.-]+)\s*:\s*(-?[\d.]+)(?:\s*#.*)?$/.exec(line) ?? [];
        if (name) found.set(name, Number(value));
      }
    }
    return found;
  }
  if (GATE_CODE.test(path) && /\.sh$/.test(path)) {
    for (const [, name = '', value = ''] of text.matchAll(/^\s*(\w*MIN(?:IMUM)?_\w+)=(-?\d+)/gm)) {
      found.set(name, Number(value));
    }
    return found;
  }
  const config = TEST_CONFIG.test(path);
  if (!SOURCE.test(path) || TEST_FILE.test(path) || !(config || GATE_CODE.test(path))) return found;
  const ts = compiler();
  const number = (node: TS.Expression): number | undefined => {
    const value = Number(node.getText().replaceAll('_', ''));
    return Number.isNaN(value) ? undefined : value;
  };
  walk(parse(path, text), (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name.getText();
      const value = number(node.initializer);
      if (/(^|_)MIN(IMUM)?(_|$)/.test(name) && value !== undefined) found.set(name, value);
    }
    if (config && ts.isPropertyAssignment(node)) {
      const names = [node.name.getText()];
      for (let up: TS.Node = node.parent; !ts.isSourceFile(up); up = up.parent) {
        if (ts.isPropertyAssignment(up)) names.unshift(up.name.getText());
      }
      const value = number(node.initializer);
      if (value !== undefined && /(^|\.)(coverage|thresholds)(\.|$)/.test(names.join('.'))) {
        found.set(names.join('.'), value);
      }
    }
  });
  return found;
}

function checkThresholds(change: Change, was: string | undefined, now: string | undefined): void {
  if (was === undefined) return;
  const old = thresholds(change.from, was);
  if (old.size === 0) return;
  const next = now === undefined ? new Map<string, number>() : thresholds(change.path, now);
  for (const [name, value] of old) {
    const current = next.get(name);
    if (current !== undefined && current >= value) continue;
    const detail = `${name}: ${String(value)} -> ${String(current ?? 'gone')}`;
    needsOwner.push({ rule: 'lowered-threshold', path: change.path, detail });
  }
}

function checkGateFile(change: Change, was: string | undefined, now: string | undefined): void {
  const paths = [...new Set([change.from, change.path])];
  for (const path of paths.filter((path) => GATE_FILES.some((pattern) => pattern.test(path)))) {
    needsOwner.push({ rule: 'gate-file', path, detail: 'a file of a gate changed' });
  }
  if (now === undefined || !ALLOWLIST.test(change.path)) return;
  const entries = (text: string): string[] =>
    lines(text).filter((line) => !line.startsWith('#') && !/^[[\]{},]+$/.test(line));
  const count = added(entries(was ?? ''), entries(now)).length;
  if (count > 0) {
    const detail = `${String(count)} line(s) added`;
    needsOwner.push({ rule: 'allowlist-entry', path: change.path, detail });
  }
}

function checkSnapshots(changes: Change[]): void {
  const snapshots = changes.filter((c) => SNAPSHOT.test(c.path) || SNAPSHOT.test(c.from));
  const [first] = snapshots;
  if (!first) return;
  if (snapshots.length > MANY_SNAPSHOTS) {
    const detail = `${String(snapshots.length)} snapshot files changed`;
    needsOwner.push({ rule: 'snapshots-bulk', path: first.path, detail });
  }
  const source = changes.some(
    ({ path }) =>
      SOURCE.test(path) &&
      !TEST_FILE.test(path) &&
      !TEST_SUPPORT.test(path) &&
      !SNAPSHOT.test(path),
  );
  if (!source) {
    const detail = 'snapshots changed and no source file did';
    needsOwner.push({ rule: 'snapshots-without-source', path: first.path, detail });
  }
}

// ---------------------------------------------------------------------------------------------

/** The two sides; `head` undefined is the working tree. */
function sides(base?: string, head?: string): { base: string; head: string | undefined } {
  const range = resolveRange(base, head);
  const mergeBase = (a: string, b: string): string => git(['merge-base', a, b]).toString().trim();
  const env = process.env;
  const explicit = base !== undefined;
  const onActions = !!env['GITHUB_EVENT_NAME'];
  if (range.kind === 'range') {
    // What is not committed yet counts in a local run.
    const local = !explicit && !onActions;
    return { base: mergeBase(range.base, range.head), head: local ? undefined : range.head };
  }
  // A push to next or main: what it added. Anywhere else there is nothing to compare with.
  if (env['GITHUB_EVENT_NAME'] !== 'push') throw new Error('no base to compare with');
  const previous = replacedBy(range.head);
  const from =
    previous?.kind === 'range'
      ? previous.base
      : git(['rev-parse', '--verify', `${range.head}^1`])
          .toString()
          .trim();
  return { base: mergeBase(from, range.head), head: range.head };
}

/** A workflow command of GitHub Actions takes these characters encoded. */
const encode = (text: string): string =>
  text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

function report(compared: string): void {
  const all = [
    ...hard.map((finding) => ({ level: 'hard', ...finding })),
    ...needsOwner.map((finding) => ({ level: 'needs-owner', ...finding })),
  ];
  // Paths and details are JSON strings: a line break in a name cannot start a line of its own.
  const shown = all.map(
    ({ level, rule, path, detail }) =>
      `  ${level} ${rule} ${JSON.stringify(path)} ${JSON.stringify(detail)}`,
  );
  const verdict = hard.length > 0 ? 'FAILED' : 'PASSED';
  const counts = `${String(hard.length)} hard, ${String(needsOwner.length)} needs-owner`;
  console.log([`test-tamper: ${verdict} (${compared}; ${counts})`, ...shown].join('\n'));
  if (process.env['GITHUB_ACTIONS'] === 'true') {
    for (const { level, rule, path, detail } of all) {
      const kind = level === 'hard' ? 'error' : 'warning';
      const file = encode(path).replaceAll(':', '%3A').replaceAll(',', '%2C');
      console.log(`::${kind} file=${file}::${encode(`test-tamper ${level} ${rule}: ${detail}`)}`);
    }
  }
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary && all.length > 0) {
    appendFileSync(summary, `### test-tamper: ${counts}\n\`\`\`\n${shown.join('\n')}\n\`\`\`\n`);
  }
}

function main(): void {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' }, json: { type: 'string' } },
  });
  // The TypeScript directory may be relative to where the script was started.
  const from = process.env['TAMPER_TYPESCRIPT_FROM'];
  process.env['TAMPER_TYPESCRIPT_FROM'] = resolve(from ?? '.');
  const json = values.json === undefined ? undefined : resolve(values.json);
  process.chdir(git(['rev-parse', '--show-toplevel']).toString().trim());

  const { base, head } = sides(values.base, values.head);
  const changes = changesBetween(base, head);
  let tested: Set<string> | undefined;
  for (const change of changes) {
    const [was, now] = [before(change), after(change)];
    checkTests(change, was, now);
    checkIgnoredFailures(change, was, now);
    checkManifest(change, was, now, () => (tested ??= testedPackages(base)));
    checkThresholds(change, was, now);
    checkGateFile(change, was, now);
  }
  checkSnapshots(changes);

  if (json !== undefined) {
    mkdirSync(dirname(json), { recursive: true });
    writeFileSync(json, `${JSON.stringify({ hard, needsOwner })}\n`);
  }
  report(`${base.slice(0, 10)}..${head?.slice(0, 10) ?? 'working tree'}`);
  if (hard.length > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`test-tamper: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
