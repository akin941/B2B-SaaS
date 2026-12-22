import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// The boundary check follows import and require of a string literal. These load or run code in a
// way it cannot see. Proven by scripts/ci/__tests__/runtime-loads.test.ts.
const UNSEEN = 'The boundary check cannot see this load; import the module by a string literal.';
const LOADERS = ['module', 'vm', 'worker_threads', 'child_process'];
const LOADER = `/^(node:)?(${LOADERS.join('|')})$/`;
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
    'no-restricted-syntax': [
      'error',
      ...[
        "ImportExpression:not([source.type='Literal'])",
        `ImportExpression[source.value=${LOADER}]`,
        // require: only called directly, with a string literal.
        "Identifier[name='require']:not(CallExpression[arguments.0.type='Literal'] > .callee):not(MemberExpression > .property):not(Property > .key)",
        `CallExpression[callee.name='require'][arguments.0.value=${LOADER}]`,
        'Identifier[name=/^(createRequire|getBuiltinModule)$/]',
        'MemberExpression > Literal[value=/^(createRequire|getBuiltinModule)$/]',
        "MemberExpression[object.name='module']:not([property.name='exports'])",
        "MemberExpression[object.name='process'][computed=true]:not([property.type='Literal'])",
        "CallExpression[callee.object.name='Reflect'][arguments.0.name='process']",
        'NewExpression[callee.name=/^(Shared)?Worker$/]',
      ].map((selector) => ({ selector, message: UNSEEN })),
    ],
  },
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
);
