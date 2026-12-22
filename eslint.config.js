import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// The boundary check follows import and require of a string literal. These load or run code in a
// way it cannot see. Proven by scripts/ci/__tests__/runtime-loads.test.ts.
const UNSEEN = 'The boundary check cannot see this load; import the module by a string literal.';
const LOADERS = ['module', 'vm', 'worker_threads', 'child_process'];
const LOADER = `/^(node:)?(${LOADERS.join('|')})$/`;
const SELECTORS = [
  "ImportExpression:not([source.type='Literal'])",
  `ImportExpression[source.value=${LOADER}]`,
  `CallExpression[callee.name='require'][arguments.0.value=${LOADER}]`,
  'Identifier[name=/^(createRequire|getBuiltinModule)$/]',
  'MemberExpression > Literal[value=/^(createRequire|getBuiltinModule)$/]',
  "MemberExpression[object.name='process'][computed=true]:not([property.type='Literal'])",
  "CallExpression[callee.object.name='Reflect'][arguments.0.name='process']",
  // The global Worker through the names no-restricted-globals does not follow.
  'MemberExpression[object.name=/^(self|window)$/][property.name=/^(Shared)?Worker$/]',
  'VariableDeclarator[init.name=/^(globalThis|self|window)$/] > ObjectPattern > Property[key.name=/^(Shared)?Worker$/]',
  'AssignmentExpression[right.name=/^(globalThis|self|window)$/] > ObjectPattern > Property[key.name=/^(Shared)?Worker$/]',
  // Another name for the global object would hide a member from the selectors above.
  "VariableDeclarator[id.type='Identifier'][init.name=/^(globalThis|self|window)$/]",
];
// In CommonJS `require` and `module` are the loader itself: every use but the plain one is refused.
const COMMONJS_SELECTORS = [
  // require: only called directly, with a string literal.
  "Identifier[name='require']:not(CallExpression[arguments.0.type='Literal'] > .callee):not(MemberExpression > .property):not(Property > .key)",
  "MemberExpression[object.name='module']:not([property.name='exports'])",
];
// Elsewhere both words are ordinary names (a field, a parameter), so only the loading forms are.
const MODULE_SELECTORS = [
  "CallExpression[callee.name='require']:not([arguments.0.type='Literal'])",
  "MemberExpression[object.name='module'][property.name=/^(require|constructor|_load)$/]",
  "MemberExpression[object.name='module'][computed=true]:not([property.type='Literal'])",
];
const restricted = (selectors) => [
  'error',
  ...selectors.map((selector) => ({ selector, message: UNSEEN })),
];
const runtimeLoads = {
  files: ['{apps,packages,modules}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  // No eslint comment can switch a rule off here: the restrictions would be worth nothing.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-eval': 'error',
    'no-new-func': 'error',
    'no-restricted-imports': [
      'error',
      {
        paths: LOADERS.flatMap((name) => [name, `node:${name}`]).map((name) => ({
          name,
          message: UNSEEN,
        })),
      },
    ],
    'no-restricted-syntax': restricted([...SELECTORS, ...MODULE_SELECTORS]),
    // Only the global: a class named Worker from a job library is an ordinary class.
    // node:worker_threads is refused by no-restricted-imports.
    'no-restricted-globals': [
      'error',
      {
        globals: ['Worker', 'SharedWorker'].map((name) => ({ name, message: UNSEEN })),
        checkGlobalObject: true,
      },
    ],
  },
};
// Later than the block above, so it replaces its selectors for these files.
const commonJsLoads = {
  files: ['{apps,packages,modules}/**/*.{cjs,cts}'],
  rules: { 'no-restricted-syntax': restricted([...SELECTORS, ...COMMONJS_SELECTORS]) },
};

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    // Generated output only: a source folder named coverage or .turbo is still linted.
    'coverage/',
    '.turbo/',
    '{apps,packages,modules}/*/coverage/',
    '{apps,packages,modules}/*/.turbo/',
    '.superpowers',
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.{js,cjs,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'writable', require: 'readonly', __dirname: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  runtimeLoads,
  commonJsLoads,
);
