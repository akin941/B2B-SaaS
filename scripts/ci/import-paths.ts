/**
 * The boundary check judges what it follows and reads. A path written into node_modules is judged
 * by rules that know only some packages, and a file with an extension it does not read is loaded
 * by Node and Vite with whatever it imports, unseen. So in apps, packages, modules and poc a local
 * path stays inside the repository and out of node_modules, names only files of a known kind, and
 * no other kind of file is kept there (docs/process/CI_GATES.md).
 *
 * Usage: import-paths.ts. Run at the repository root. Reads tracked files and new files that are
 * not ignored; runs none of them. Exit: 0 clean, 1 violations, 2 the check could not be done.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix, resolve } from 'node:path';
import ts from 'typescript';
import { gitList } from './git-range.ts';

const TREES = /^(apps|packages|modules|poc)\//;
/** The extensions the boundary check reads (`depcruise --info`). Case counts. */
const CODE = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
/** What the web application may import besides code; the other places import JSON only. */
const WEB = /^apps\/web\//;
const WEB_DATA = [
  ...['.json', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.ico'],
  '.woff2',
];
const DATA = ['.json'];
/** What Vite builds for the browser: there `new URL(…, import.meta.url)` puts a file in the build. */
const BUNDLED = /^(apps\/web|packages\/contracts)\/(?!(test|e2e)\/)/;
/** Files that are kept but never imported. A new kind of file is added here. */
const WEB_KEPT = ['.html', '.md', '.txt', '.webmanifest'];
const KEPT = ['.md', '.sql', '.sh'];
const KEPT_NAMES = ['.gitignore', '.gitkeep', '.dockerignore', '.DS_Store', 'Dockerfile'];
/** The one form of a script element: anything else in an HTML file is refused, comments included. */
const SCRIPT = /<script type="module" src="([\w./-]+)"><\/script>/g;
/** TypeScript lets the name of the built file stand for its source. */
const SOURCES: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
};
/** What Node or Vite try when a path names no file. `.node` is a compiled addon. */
const GUESSED = [...CODE, '.d.ts', '.json', '.node'];
/** Calls of Vitest that load the module they name. */
const VITEST_LOADS = ['mock', 'doMock', 'importActual', 'importMock'];

const config = createRequire(import.meta.url)(resolve('.dependency-cruiser.cjs')) as {
  options: { exclude: { path: string[] } };
};
/** Generated folders, which the boundary check skips. */
const UNREAD = config.options.exclude.path.map((pattern) => new RegExp(pattern));
const root = realpathSync('.');

const problems: string[] = [];

const importable = (file: string): string[] => [...CODE, ...(WEB.test(file) ? WEB_DATA : DATA)];
const packageOf = (file: string): string => file.split('/').slice(0, 2).join('/');
const inModules = (path: string): boolean =>
  path.split('/').some((segment) => segment.toLowerCase() === 'node_modules');
const outside = (path: string): boolean => path === '..' || path.startsWith('../');

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Every file a tool might take for this path: the file itself, or else each guess. */
function resolutions(target: string): string[] {
  if (isFile(target)) return [target];
  const extension = posix.extname(target);
  const stem = target.slice(0, target.length - extension.length);
  return [
    ...(SOURCES[extension] ?? []).map((source) => stem + source),
    ...GUESSED.map((guess) => target + guess),
    ...GUESSED.map((guess) => posix.join(target, `index${guess}`)),
  ].filter(isFile);
}

/** Why the files behind a local path may not be loaded, if they may not. */
function refusedTarget(found: string[], allowed: string[]): string | undefined {
  for (const path of found) {
    // Where a link leads, not what it is called.
    const real = posix.relative(root, realpathSync(path));
    if (outside(real)) return 'leads outside the repository';
    if (inModules(real)) return 'leads into node_modules';
    if (!allowed.includes(posix.extname(path))) {
      return `names ${path}, a kind of file that may not be imported here`;
    }
  }
  return undefined;
}

/** Why `specifier`, written in `file`, may not stand there. A URL is always a relative path. */
function refused(file: string, specifier: string, url: boolean): string | undefined {
  if (/[\\\s\p{Cc}]/u.test(specifier)) return 'holds a backslash, a space or a control character';
  if (specifier.startsWith('node:')) return undefined;
  const scheme = /^[A-Za-z][\w+.-]*:/.exec(specifier)?.[0];
  if (scheme !== undefined) {
    // Elsewhere than in a build, an address of another protocol loads nothing.
    const loads = !url || BUNDLED.test(file) || /^(data|file):$/i.test(scheme);
    return loads ? `is a ${scheme} address` : undefined;
  }
  if (specifier.startsWith('/')) return 'is an absolute path';
  if (!url && !/^\.\.?($|\/)/.test(specifier)) {
    // The name of a package: the boundary rules judge it, so it must be nothing but a name.
    if (/[?%]|(?!^)#/.test(specifier)) return 'holds a query, a fragment or an encoding';
    if (inModules(specifier) || specifier.split('/').some((s) => ['', '.', '..'].includes(s))) {
      return 'is a package name with a path of its own';
    }
    return undefined;
  }
  if (/[?#%]/.test(specifier)) return 'holds a query, a fragment or an encoding';
  const target = posix.join(posix.dirname(file), specifier);
  if (outside(target)) return 'leads outside the repository';
  if (inModules(target)) return 'leads into node_modules';
  if (UNREAD.some((pattern) => pattern.test(target))) {
    return 'leads into a generated folder, which the boundary check does not read';
  }
  if (url && !BUNDLED.test(file)) return undefined;
  // A URL is taken as it is written: no extension is guessed for it.
  const found = url ? [target].filter(isFile) : resolutions(target);
  if (found.length === 0) return 'names no file';
  if (url && packageOf(target) !== packageOf(file)) return 'puts a file of another package in';
  return refusedTarget(found, importable(file));
}

const isImportMeta = (node: ts.Node): boolean =>
  ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;

/** What is left of an expression once TypeScript's types are stripped, as a tool sees it. */
function erased(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isNonNullExpression(inner) ||
    ts.isTypeAssertionExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** The specifier a node loads by, and whether it is read as a URL. */
function specifierOf(node: ts.Node): { at: ts.Node | undefined; url: boolean } | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return { at: node.moduleSpecifier, url: false };
  }
  if (ts.isExternalModuleReference(node)) return { at: node.expression, url: false };
  if (ts.isImportTypeNode(node)) {
    const argument = node.argument;
    return { at: ts.isLiteralTypeNode(argument) ? argument.literal : undefined, url: false };
  }
  if (ts.isCallExpression(node)) {
    const callee = erased(node.expression);
    const loads =
      callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && callee.text === 'require') ||
      (ts.isPropertyAccessExpression(callee) &&
        erased(callee.expression).getText() === 'vi' &&
        VITEST_LOADS.includes(callee.name.text));
    const [first] = node.arguments;
    return loads && first ? { at: erased(first), url: false } : undefined;
  }
  return undefined;
}

function checkCode(file: string): void {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: unknown[] };
  if (parseDiagnostics.length > 0) throw new Error('does not parse');
  const fail = (node: ts.Node, reason: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    problems.push(`${file}:${String(line + 1)}: ${reason}`);
  };
  const judge = (at: ts.Node, specifier: string, url: boolean): void => {
    const reason = refused(file, specifier, url);
    if (reason !== undefined) fail(at, `${JSON.stringify(specifier)} ${reason}`);
  };
  // A comment that names the module JSX is compiled against: an import nothing else shows.
  if (/@jsxImportSource/.test(text)) fail(source, '@jsxImportSource adds an import of its own');

  const visit = (node: ts.Node): void => {
    const loaded = specifierOf(node);
    if (loaded?.at !== undefined && ts.isStringLiteralLike(loaded.at)) {
      judge(loaded.at, loaded.at.text, loaded.url);
    }
    if (ts.isNewExpression(node) && erased(node.expression).getText(source) === 'URL') {
      const [path, base] = (node.arguments ?? []).map(erased);
      if (path && base?.getText(source).replace(/\s/g, '') === 'import.meta.url') {
        if (ts.isStringLiteralLike(path)) judge(path, path.text, true);
        else if (BUNDLED.test(file)) fail(node, 'the path of a new URL must be written out');
      }
    }
    // Vite loads every file a pattern matches, of any kind and from anywhere.
    const glob =
      (ts.isPropertyAccessExpression(node) && node.name.text.startsWith('glob')) ||
      ts.isElementAccessExpression(node);
    if (glob && isImportMeta(erased(node.expression)))
      fail(node, 'import.meta.glob is not allowed');
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Vite bundles what a script element of a page names. */
function checkHtml(file: string): void {
  const text = readFileSync(file, 'utf8');
  const scripts = [...text.matchAll(SCRIPT)];
  if (scripts.length !== (text.match(/<script/gi) ?? []).length) {
    problems.push(`${file}: a script must be exactly <script type="module" src="…"></script>`);
  }
  const home = packageOf(file);
  for (const [, src = ''] of scripts) {
    const target = src.startsWith('/')
      ? posix.join(home, src)
      : posix.join(posix.dirname(file), src);
    const reason =
      src.startsWith('//') || !target.startsWith(`${home}/src/`) || inModules(target)
        ? 'must be a file under src/ of its package'
        : isFile(target)
          ? refusedTarget([target], CODE)
          : 'names no file';
    if (reason !== undefined) problems.push(`${file}: script ${JSON.stringify(src)} ${reason}`);
  }
}

function main(): void {
  const files = [
    ...new Set(gitList(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])),
  ].filter((file) => TREES.test(file));
  let checked = 0;
  for (const file of files) {
    // A link is refused by import-stand-ins.ts, and a deleted file holds nothing.
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) continue;
    // Ignored, so it was forced in: a package of this name would load it, and no one reads it.
    if (inModules(file)) {
      problems.push(`${file}: a file under node_modules does not belong in the repository`);
      continue;
    }
    const name = posix.basename(file);
    const extension = posix.extname(name);
    const kept = [...importable(file), ...(WEB.test(file) ? WEB_KEPT : KEPT)];
    if (!kept.includes(extension) && !KEPT_NAMES.includes(name)) {
      problems.push(`${file}: a kind of file that nothing checks`);
    }
    const check = CODE.includes(extension)
      ? checkCode
      : extension === '.html'
        ? checkHtml
        : undefined;
    if (!check) continue;
    checked += 1;
    try {
      check(file);
    } catch (error) {
      problems.push(
        `${file}: cannot be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (checked === 0) throw new Error('no source file found: not the repository root?');
  if (problems.length === 0) {
    console.log(`import-paths: PASSED (${String(checked)} files)`);
    return;
  }
  const footer =
    'Import a package by its name and a local file of a listed kind by its path. The lists are ' +
    'in scripts/ci/import-paths.ts; that file is a critical path.';
  console.error(['import-paths: FAILED', ...problems.map((p) => `  - ${p}`), footer].join('\n'));
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`import-paths: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
