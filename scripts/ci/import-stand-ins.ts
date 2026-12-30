/**
 * The boundary check judges an import by what the specifier and the workspace say. Configuration
 * can make a tool load something else: `imports` or `browser` in a package.json, an alias or a
 * resolving plugin in a Vite or Vitest configuration, `paths` in a tsconfig, a condition of
 * `exports`, a Node flag in a script. The stand-in is then all the boundary check sees. So every
 * such place says what it MAY hold, and anything else is refused (docs/process/CI_GATES.md).
 *
 * Usage: import-stand-ins.ts [--print]. Run at the repository root. Reads tracked files and new
 * files that are not ignored; runs none of them. `--print` also shows the pin of each configuration.
 * Exit: 0 clean, 1 violations, 2 the check could not be done.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { gitList } from './git-range.ts';

type Json = Record<string, unknown>;

/** The configurations of the test and build tools, under every name they are started with. */
const TOOL_CONFIG =
  /^((vite|vitest|playwright)(\.[\w-]+)*\.config\.[cm]?[jt]sx?|vitest\.(workspace|projects)(\..*)?)$/i;
const TSCONFIG = /^tsconfig[^/]*\.json$/i;
const JSCONFIG = /^jsconfig[^/]*\.json$/i;

/**
 * What a tool configuration may be. A configuration is code and can redirect an import in more ways
 * than a list of keys could name, so each is compared as a whole: the SHA-256 of its tokens and
 * line breaks, so that comments and indentation are free. A new or changed one is read by the reviewer of this file, and
 * `--print` shows its pin. A key that is a bare file name holds for any directory, the others for one file.
 */
const PINNED_CONFIGS: Readonly<Record<string, readonly string[]>> = {
  // Unit tests: everything but `*.db.test.ts`.
  'vitest.config.ts': ['b29da60784acad4d4999bb6d1dd8bf2836f77e47e443c4c59053cc05a5606669'],
  // Database tests of a package: without and with the seeded database of packages/testing.
  'vitest.db.config.ts': [
    'a1db6108f84fd619ed99ac7cfeaf125739e5eaa2285aed2c984052924b3032c0',
    'cab2d3738fa8f219f1aa83e826c59ece1ce8113641b5447de09bad81c7716fc7',
  ],
  'apps/web/playwright.config.ts': [
    'e8b2c76c8cb95428e64e59247d10fbf4b4aac39820fb46872717de093a76a487',
  ],
  'apps/web/vite.config.ts': ['7bb2fdc8bde98a844788ea9425784ae9917d54d1b96316acce0902c3dfc27c9a'],
  'apps/web/vitest.config.ts': ['a6f9d7b7a80ae6958cf002345adb361b6fc8f713793f1113aa72f059f8ed38bb'],
  'packages/testing/vitest.db.config.ts': [
    '447369c5994de3c3e3b15802227b163f91b5f25a1d74f254351142a9107ab5c5',
  ],
  'packages/testing/vitest.leak.config.ts': [
    'e899864d0da68c2105c12e948e2458cde5409c7440483b857056c76590e10a21',
  ],
  // An alias: the listing test gets an empty database module in the place of the real one.
  'packages/testing/test/leak-gate/listing/vitest.config.ts': [
    'f82027245ca86d09cb74cb8cde9b398f4d19c57a71ac0c57d2f8508f6d9b1e7d',
  ],
  // An alias: `#agent-sdk` becomes the installed Agent SDK. See PINNED_IMPORTS.
  'poc/runtime-a/vitest.trial.config.ts': [
    '5f53fcccde45bbcc17160e1e9e6ccb61220d45ce4116699f81c75c1df4455fa4',
  ],
};

/**
 * The only `imports` field there is. With the alias of poc/runtime-a/vitest.trial.config.ts, pinned
 * above, it is how the trial gets the Agent SDK without a dependency on it (ADR-0027).
 */
const PINNED_IMPORTS: Readonly<Record<string, Json>> = {
  'poc/runtime-a/package.json': { '#agent-sdk': './src/agent-sdk.absent.ts' },
};

const WORKSPACE_MANIFEST = /^(apps|packages|modules|poc)\/[^/]+\/package\.json$/;
/** What says who and what a package is: no tool loads anything by it. */
const ABOUT_KEYS = [
  ...['description', 'license', 'keywords', 'author', 'contributors'],
  ...['homepage', 'repository', 'bugs', 'funding'],
];
const ROOT_KEYS = [
  ...ABOUT_KEYS,
  ...['name', 'version', 'private', 'type', 'packageManager', 'engines'],
  ...['scripts', 'devDependencies'],
];
// Not here, among others: browser, main, module, types, typesVersions, publishConfig,
// dependenciesMeta, imports (see PINNED_IMPORTS).
const PACKAGE_KEYS = [
  ...ABOUT_KEYS,
  ...['name', 'version', 'private', 'type', 'exports', 'scripts'],
  ...['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'],
];
/** A source file of the package, without conditions and without a way out of it. */
const EXPORT_KEY = /^\.(\/[\w-]+)*$/;
const EXPORT_TARGET = /^\.\/src\/([\w-]+\/)*[\w-]+\.ts$/;
/** What a script of a workspace package may be: none hands a tool a flag or a file of its choice. */
const PACKAGE_SCRIPTS = [
  'tsc -p tsconfig.json',
  'eslint . --max-warnings 0',
  'vitest run --passWithNoTests',
  'vitest run --config vitest.db.config.ts',
  'vite',
  'vite build',
];
/** A plain call: a subcommand at most, no flag and no file. */
const PLAIN_CALL = /^(vite|vitest)( (run|watch|related|bench|dev|build|preview))?$/;
/**
 * The root has scripts of many kinds, so they are held to a closed form: no character with which a
 * shell changes a word before a tool reads it, no variable that Node reads, and no flag but these.
 * A script that needs more is pinned as a whole below.
 */
const SHELL_REWRITES = /["'\\$`]/;
const NODE_VARIABLES = /node[_-]options|node_path/i;
const ROOT_FLAGS = [
  ...['--check', '--config', '--db', '--dir', '--filter', '--hookTimeout', '--json', '--runs'],
  ...['--testTimeout', '-p', '-u'],
];
const PINNED_ROOT_SCRIPTS: readonly string[] = [
  'eslint . --max-warnings 0 --ignore-pattern "apps/**" --ignore-pattern "packages/**" --ignore-pattern "modules/**"',
  "vitest run --dir scripts --testTimeout=60000 --hookTimeout=60000 --exclude '**/*.db.test.ts'",
];
/** PostCSS configurations: the Vite build loads one by itself, and it names modules to load. */
const POSTCSS_CONFIG = /^(\.?postcssrc(\..*)?|postcss\.config\..*)$/i;

const TSCONFIG_KEYS = ['extends', 'include', 'exclude', 'compilerOptions'];
// Not here, among others: paths, baseUrl, rootDirs, typeRoots, jsxImportSource, customConditions,
// moduleSuffixes, plugins, preserveSymlinks.
const COMPILER_OPTIONS = [
  ...['target', 'lib', 'types', 'module', 'moduleResolution', 'jsx', 'skipLibCheck', 'noEmit'],
  ...['strict', 'noImplicitAny', 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes'],
  ...['verbatimModuleSyntax', 'isolatedModules', 'noUnusedLocals', 'noUnusedParameters'],
  ...['allowImportingTsExtensions', 'resolveJsonModule'],
];
const BASE_TSCONFIG = 'tsconfig.base.json';

const problems: string[] = [];
const fail = (file: string, text: string): void => {
  problems.push(`${file}: ${text}`);
};

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const unknownKeys = (object: Json, allowed: string[]): string[] =>
  Object.keys(object).filter((key) => !allowed.includes(key));

function checkManifest(file: string): void {
  const content: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isObject(content)) {
    fail(file, 'is not an object');
    return;
  }
  const root = file === 'package.json';
  if (!root && !WORKSPACE_MANIFEST.test(file)) {
    fail(file, 'a package.json belongs at the root or at the root of a workspace package');
    return;
  }
  const pinned = PINNED_IMPORTS[file];
  const allowed = [...(root ? ROOT_KEYS : PACKAGE_KEYS), ...(pinned ? ['imports'] : [])];
  for (const key of unknownKeys(content, allowed)) fail(file, `"${key}" is not allowed`);
  if (pinned && !isDeepStrictEqual(content['imports'], pinned)) {
    fail(file, `"imports" must be exactly ${JSON.stringify(pinned)}`);
  }
  if (!root && content['exports'] !== undefined) {
    const exports = content['exports'];
    if (!isObject(exports)) fail(file, '"exports" must be a map of subpaths');
    for (const [key, target] of Object.entries(isObject(exports) ? exports : {})) {
      if (!EXPORT_KEY.test(key) || typeof target !== 'string' || !EXPORT_TARGET.test(target)) {
        fail(file, `"exports" ${JSON.stringify(key)} must name a .ts file under ./src/`);
      }
    }
  }
  const scripts = content['scripts'] ?? {};
  if (!isObject(scripts)) {
    fail(file, '"scripts" must be a map');
    return;
  }
  for (const [name, script] of Object.entries(scripts)) {
    if (typeof script !== 'string') fail(file, `script "${name}" is not a string`);
    else if (root) checkRootScript(file, name, script);
    else if (!PACKAGE_SCRIPTS.includes(script) && !PLAIN_CALL.test(script)) {
      fail(file, `script "${name}" is not one of the scripts a package may have`);
    }
  }
}

function checkRootScript(file: string, name: string, script: string): void {
  if (PINNED_ROOT_SCRIPTS.includes(script)) return;
  const words = script.split(/\s+/);
  const unlisted = words.some(
    (word) => word.startsWith('-') && !ROOT_FLAGS.includes(word.split('=')[0] ?? ''),
  );
  if (unlisted || SHELL_REWRITES.test(script) || NODE_VARIABLES.test(script)) {
    fail(file, `script "${name}" holds what changes what is loaded, or may hide it`);
    return;
  }
  for (const [index, word] of words.entries()) {
    const [flag, ...value] = word.split('=');
    if (flag !== '--config') continue;
    const config = value.length > 0 ? value.join('=') : (words[index + 1] ?? '');
    // Only a name that is pinned below; a path that leaves the repository is none.
    if (!TOOL_CONFIG.test(posix.basename(config)) || /^\/|\.\./.test(config)) {
      fail(file, `script "${name}" names a configuration that is not checked`);
    }
  }
}

/**
 * The tokens of a source file, each with whether a line break comes before it: the language gives
 * one a meaning (`return`, then a new line, returns nothing). Comments and indentation are not in
 * it. Throws if the file does not parse.
 */
function pinOf(file: string): string {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: unknown[] };
  if (parseDiagnostics.length > 0) throw new Error('does not parse');
  let pinned = '';
  let end = 0;
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
      return;
    }
    const children = node.getChildren(source);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    const token = node.getText(source);
    if (token === '') return;
    // What is between two tokens is white space and comments.
    const between = text.slice(end, node.getStart(source));
    pinned += `${/[\n\r\u2028\u2029]/.test(between) ? '\n' : ' '}${token}`;
    end = node.getEnd();
  };
  visit(source);
  return createHash('sha256').update(pinned.trimStart()).digest('hex');
}

function checkToolConfig(file: string): void {
  const pin = pinOf(file);
  const allowed = [
    ...(PINNED_CONFIGS[file] ?? []),
    ...(PINNED_CONFIGS[posix.basename(file)] ?? []),
  ];
  if (!allowed.includes(pin)) {
    fail(file, `is not a pinned configuration (PINNED_CONFIGS; its pin is ${pin})`);
  }
}

function checkTsconfig(file: string): void {
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, 'utf8'));
  const content: unknown = parsed.config;
  if (parsed.error || !isObject(content)) {
    fail(file, 'cannot be read');
    return;
  }
  for (const key of unknownKeys(content, TSCONFIG_KEYS)) fail(file, `"${key}" is not allowed`);
  const options = content['compilerOptions'] ?? {};
  if (!isObject(options)) {
    fail(file, '"compilerOptions" must be a map');
    return;
  }
  for (const key of unknownKeys(options, COMPILER_OPTIONS)) {
    fail(file, `compilerOptions "${key}" is not allowed`);
  }
  const base = content['extends'];
  const extendsBase =
    typeof base === 'string' &&
    base.startsWith('.') &&
    posix.join(posix.dirname(file), base) === BASE_TSCONFIG;
  // The base extends nothing; every other one extends the base or nothing.
  if (base !== undefined && (file === BASE_TSCONFIG || !extendsBase)) {
    fail(file, `may extend only ${BASE_TSCONFIG} of the root`);
  }
}

function main(): void {
  const files = [
    ...new Set(gitList(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])),
  ];
  let checked = 0;
  for (const file of files) {
    const name = posix.basename(file);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    // A tool follows a link to a configuration, or to a directory that holds one; this list does not.
    if (stat.isSymbolicLink()) {
      fail(file, 'is a symbolic link');
      continue;
    }
    const check =
      name === 'package.json'
        ? checkManifest
        : TOOL_CONFIG.test(name)
          ? checkToolConfig
          : TSCONFIG.test(name)
            ? checkTsconfig
            : undefined;
    if (JSCONFIG.test(name)) fail(file, 'a jsconfig can redirect imports and nothing needs one');
    if (POSTCSS_CONFIG.test(name)) fail(file, 'a PostCSS configuration loads modules by name');
    if (!check) continue;
    checked += 1;
    try {
      check(file);
    } catch (error) {
      fail(file, `cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (process.argv.includes('--print') && check === checkToolConfig) {
      console.log(`${pinOf(file)}  ${file}`);
    }
  }
  if (checked === 0)
    throw new Error('no manifest or configuration found: not the repository root?');
  if (problems.length === 0) {
    console.log(`import-stand-ins: PASSED (${String(checked)} files)`);
    return;
  }
  const footer =
    'The lists are in scripts/ci/import-stand-ins.ts (keys, scripts, options, PINNED_*). After ' +
    'reading the change, add it there; `node scripts/ci/import-stand-ins.ts --print` shows the ' +
    'pin of each configuration. That file is a critical path.';
  console.error(
    ['import-stand-ins: FAILED', ...problems.map((p) => `  - ${p}`), footer].join('\n'),
  );
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`import-stand-ins: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
