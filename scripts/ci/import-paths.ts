/**
 * The boundary check judges what it follows and reads. A path written into node_modules is judged
 * by rules that know only some packages, and a file with an extension it does not read is loaded
 * by Node and Vite with whatever it imports, unseen. So in apps, packages, modules and poc a local
 * path stays inside the repository and out of node_modules and names only a kind of file that may
 * be imported (docs/process/CI_GATES.md).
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
/** A tool here loads these and no gate reads them; so is a code extension in other letters. */
const UNREAD_CODE = ['.es', '.es6', '.node', '.wasm'];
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

const OUTSIDE = 'leads outside the repository: keep the file in it';
const IN_MODULES = 'leads into node_modules: import the package by its name';
const QUERY =
  'holds ?, # or %: import the file by its plain path (?url, ?raw and ?worker are not opened)';

const config = createRequire(import.meta.url)(resolve('.dependency-cruiser.cjs')) as {
  options: { exclude: { path: string[] } };
};
/** Generated folders, which the boundary check skips. */
const UNREAD = config.options.exclude.path.map((pattern) => new RegExp(pattern));
const root = realpathSync('.');

const problems: string[] = [];

const importable = (file: string): string[] => [...CODE, ...(WEB.test(file) ? WEB_DATA : DATA)];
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
    if (outside(real)) return OUTSIDE;
    if (inModules(real)) return IN_MODULES;
    if (!allowed.includes(posix.extname(path))) {
      return `names ${path}, a kind of file that may not be imported here: give code one of ${CODE.join(' ')}, and data a kind this place may import`;
    }
  }
  return undefined;
}

/** Why `specifier`, written in `file`, may not stand there. A URL is always a relative path. */
function refused(file: string, specifier: string, url: boolean): string | undefined {
  if (/[\\\s\p{Cc}]/u.test(specifier)) {
    return 'holds a backslash, a space or a control character: write the path with / alone';
  }
  if (specifier.startsWith('node:')) return undefined;
  const scheme = /^[A-Za-z][\w+.-]*:/.exec(specifier)?.[0];
  if (scheme !== undefined) {
    // Elsewhere than in a build, an address of another protocol loads nothing.
    const loads = !url || BUNDLED.test(file) || /^(data|file):$/i.test(scheme);
    return loads ? `is a ${scheme} address: import a file or a package` : undefined;
  }
  if (specifier.startsWith('/')) return 'is an absolute path: write it relative to this file';
  if (!url && !/^\.\.?($|\/)/.test(specifier)) {
    // The name of a package: the boundary rules judge it, so it must be nothing but a name.
    if (/[?%]|(?!^)#/.test(specifier)) return QUERY;
    if (inModules(specifier) || specifier.split('/').some((s) => ['', '.', '..'].includes(s))) {
      return 'is a package name with a path of its own: write the name and an exported subpath';
    }
    return undefined;
  }
  if (/[?#%]/.test(specifier)) return QUERY;
  const target = posix.join(posix.dirname(file), specifier);
  if (outside(target)) return OUTSIDE;
  if (inModules(target)) return IN_MODULES;
  if (UNREAD.some((pattern) => pattern.test(target))) {
    return 'leads into a generated folder, which no gate reads: move the file out of it';
  }
  if (url && !BUNDLED.test(file)) return undefined;
  // A URL is taken as it is written: no extension is guessed for it.
  const found = url ? [target].filter(isFile) : resolutions(target);
  if (found.length === 0) return 'names no file: write the path of one that exists';
  return refusedTarget(found, importable(file));
}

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
  const judge = (at: ts.Node, specifier: string, url: boolean): void => {
    const reason = refused(file, specifier, url);
    if (reason === undefined) return;
    const { line } = source.getLineAndCharacterOfPosition(at.getStart(source));
    problems.push(`${file}:${String(line + 1)}: ${JSON.stringify(specifier)} ${reason}`);
  };
  const visit = (node: ts.Node): void => {
    const loaded = specifierOf(node);
    if (loaded?.at !== undefined && ts.isStringLiteralLike(loaded.at)) {
      judge(loaded.at, loaded.at.text, loaded.url);
    }
    if (ts.isNewExpression(node) && erased(node.expression).getText(source) === 'URL') {
      const [path, base] = (node.arguments ?? []).map(erased);
      // `import.meta.url` by its syntax tree: a comment inside it changes nothing.
      const own =
        base &&
        ts.isPropertyAccessExpression(base) &&
        base.name.text === 'url' &&
        ts.isMetaProperty(erased(base.expression));
      if (own && path && ts.isStringLiteralLike(path)) judge(path, path.text, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Vite bundles what a script of a page names, and what an inline module script imports. */
function checkPage(file: string): void {
  for (const [, attributes = ''] of readFileSync(file, 'utf8').matchAll(/<script\b([^>]*)>/gi)) {
    const src = /(?<![\w-])src\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1];
    if (src === undefined) {
      problems.push(`${file}: an inline script: move its code into a file and name it with src`);
    } else if (!/^(https?:)?\/\//i.test(src)) {
      // Another host is no file of ours. `/…` starts at the root of the application, and Vite
      // looks in public/ first: a file there is copied, not bundled.
      const copied = posix.join('apps/web/public', src);
      if (src.startsWith('/') && copied.startsWith('apps/web/public/') && isFile(copied)) continue;
      const path = src.startsWith('/')
        ? posix.relative(posix.dirname(file), `apps/web${src}`)
        : src;
      const reason =
        refused(file, /^\.\.?\//.test(path) ? path : `./${path}`, false) ??
        (WEB.test(posix.join(posix.dirname(file), path))
          ? undefined
          : 'leads out of apps/web: name a file of the application');
      if (reason !== undefined) problems.push(`${file}: script ${JSON.stringify(src)} ${reason}`);
    }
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
      problems.push(`${file}: under node_modules: remove it and declare the package instead`);
      continue;
    }
    const extension = posix.extname(file);
    const lower = extension.toLowerCase();
    if (!CODE.includes(extension) && [...CODE, ...UNREAD_CODE].includes(lower)) {
      const remedy = ['.node', '.wasm'].includes(lower)
        ? 'remove it, or add the kind in a reviewed change'
        : `rename it to one of ${CODE.join(' ')}`;
      problems.push(`${file}: code that no gate reads: ${remedy}`);
    }
    // What is in public/ is copied as it is, not built.
    const page = extension === '.html' && WEB.test(file) && !file.startsWith('apps/web/public/');
    const check = CODE.includes(extension) ? checkCode : page ? checkPage : undefined;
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
    'What each rule holds: docs/process/CI_GATES.md. The lists are in scripts/ci/import-paths.ts, ' +
    'a critical path.';
  console.error(['import-paths: FAILED', ...problems.map((p) => `  - ${p}`), footer].join('\n'));
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`import-paths: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
