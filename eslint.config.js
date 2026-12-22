import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// The boundary check follows import and require of a string literal. These load a module in a way
// it cannot see. Proven by scripts/ci/__tests__/runtime-loads.test.ts.
const UNSEEN = 'The boundary check cannot see this load; import the module by a string literal.';
const runtimeLoads = {
  files: ['{apps,packages,modules}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  rules: {
    'no-restricted-imports': [
      'error',
      { paths: ['module', 'node:module'].map((name) => ({ name, message: UNSEEN })) },
    ],
    'no-restricted-syntax': [
      'error',
      ...[
        "ImportExpression:not([source.type='Literal'])",
        'ImportExpression[source.value=/^(node:)?module$/]',
        "CallExpression[callee.name='require']:not([arguments.0.type='Literal'])",
        "CallExpression[callee.name='require'][arguments.0.value=/^(node:)?module$/]",
        'Identifier[name=/^(createRequire|getBuiltinModule)$/]',
        'MemberExpression > Literal[value=/^(createRequire|getBuiltinModule)$/]',
        "MemberExpression[object.name='module'][property.name='require']",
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
