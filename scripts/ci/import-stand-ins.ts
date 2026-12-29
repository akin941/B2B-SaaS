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
 * than a list of keys could name, so each is compared as a whole: the SHA-256 of its tokens, so that
 * comments and layout are free. A new or changed one is read by the reviewer of this file, and
 * `--print` shows its pin. A key that is a bare file name holds for any directory, the others for one file.
 */
const PINNED_CONFIGS: Readonly<Record<string, readonly string[]>> = {
  // Unit tests: everything but `*.db.test.ts`.
  'vitest.config.ts': ['f92943a3cc17dc6dbb9b25ceb40496d94dd40cdfb6c24fa84f95d2c320228b26'],
  // Database tests of a package: without and with the seeded database of packages/testing.
  'vitest.db.config.ts': [
    'c30e878b6994de38ffc216c0f0507165b28acdd09337469ac7d1a3794e9a4584',
    'fd65afd11e7b4a9ab3041a5fd6fd66266a414d5e88d79db413f88ff6cdcd11d9',
  ],
  'apps/web/playwright.config.ts': [
    '771e9ff43d0eebffd07f9a4a179ae32f92c01f4a9369f805e40cd29c30173214',
  ],
  'apps/web/vite.config.ts': ['aef0c626e32eed74d007a990aa257fd6c0bbe43928b990249af5c4ee2ce751bc'],
  'apps/web/vitest.config.ts': ['be544f14e7b42fcef2b031db1759918cf4866a45dbcb89424c72e78dc47fccaf'],
  'packages/testing/vitest.db.config.ts': [
    'b1023e2bf991441922d2a5ca4712c8c2b4e77a02c84c42916878a3ece80974fa',
  ],
  'packages/testing/vitest.leak.config.ts': [
    '0e664c654c20a5d418f7d5b9eaab50450f778e0d68dea635b0b11763ef528740',
  ],
  // An alias: the listing test gets an empty database module in the place of the real one.
  'packages/testing/test/leak-gate/listing/vitest.config.ts': [
    '9d1780788718fe2b73e9f625859c4ff89eab19fb1f8ee17d938a9e532554670e',
  ],
  // An alias: `#agent-sdk` becomes the installed Agent SDK. See PINNED_IMPORTS.
  'poc/runtime-a/vitest.trial.config.ts': [
    '7fd3e02997c4a57522d7e93a974dc01d40b7043dfa5d4eadc4bb052af3035ebf',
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
const ROOT_KEYS = [
  ...['name', 'version', 'private', 'type', 'license', 'packageManager', 'engines'],
  ...['scripts', 'devDependencies'],
];
// Not here, among others: browser, main, module, types, typesVersions, publishConfig,
// dependenciesMeta, imports (see PINNED_IMPORTS).
const PACKAGE_KEYS = [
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
/** The root has scripts of many kinds; these flags and variables load or resolve something else. */
const ROOT_SCRIPT_FLAGS =
  /(^|[\s'"=])(--import|--require|-r|--loader|--experimental-loader|--conditions|-C|--env-file|--env-file-if-exists|--experimental-config-file|--experimental-default-config-file|--alias|--resolve|--tsconfig)(?![\w-])|NODE_OPTIONS|NODE_PATH/;
const CONFIG_FLAG = /(?:^|\s)(?:--config|-c)(?![\w-])(?:\s*=\s*|\s*)("[^"]*"|'[^']*'|\S*)/g;

const TSCONFIG_KEYS = ['extends', 'include', 'exclude', 'compilerOptions'];
// Not here, among others: paths, baseUrl, rootDirs, typeRoots, jsxImportSource, customConditions,
// moduleSuffixes, plugins, preserveSymlinks.
const COMPILER_OPTIONS = [
  ...['target', 'lib', 'types', 'module', 'moduleResolution', 'jsx', 'skipLibCheck', 'noEmit'],
  ...['strict', 'noImplicitAny', 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes'],
  ...['verbatimModuleSyntax', 'isolatedModules', 'noUnusedLocals', 'noUnusedParameters'],
  'allowImportingTsExtensions',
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
    else if (!root && !PACKAGE_SCRIPTS.includes(script)) {
      fail(file, `script "${name}" is not one of the scripts a package may have`);
    } else if (root) {
      if (ROOT_SCRIPT_FLAGS.test(script)) {
        fail(file, `script "${name}" has a flag or variable that changes what is loaded`);
      }
      for (const [, value = ''] of script.matchAll(CONFIG_FLAG)) {
        const config = value.replace(/^(["'])(.*)\1$/, '$2');
        // Only a name that is pinned below; a path that leaves the repository is none.
        if (!TOOL_CONFIG.test(posix.basename(config)) || /^\/|\.\.|\$/.test(config)) {
          fail(file, `script "${name}" names a configuration that is not checked`);
        }
      }
    }
  }
}

/** The tokens of a source file: no comment and no layout is one. Throws if it does not parse. */
function pinOf(file: string): string {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: unknown[] };
  if (parseDiagnostics.length > 0) throw new Error('does not parse');
  const tokens: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) {
      return;
    }
    const children = node.getChildren(source);
    if (children.length === 0) tokens.push(node.getText(source));
    else children.forEach(visit);
  };
  visit(source);
  return createHash('sha256').update(tokens.filter(Boolean).join('\n')).digest('hex');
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
  console.error(['import-stand-ins: FAILED', ...problems.map((p) => `  - ${p}`)].join('\n'));
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`import-stand-ins: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
