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
// A server of its own would be one without the guard: packages/registry/README.md.
const SERVER =
  'Only apps/server/src/http/server.ts makes a server: declare a route with defineRoute.';
const SERVER_MODULE = String.raw`/^(fastify(\/.*)?|(node:)?(http|https|http2|net|tls))$/`;
const SERVER_SELECTORS = [
  `ImportExpression[source.value=${SERVER_MODULE}]`,
  `CallExpression[callee.name='require'][arguments.0.value=${SERVER_MODULE}]`,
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

// Tenant data is reached through `withTenantTx` alone (packages/db/README.md). The transaction
// refuses these at run time as well, where it can see them. Proven by
// scripts/ci/__tests__/tenant-gate-lint.test.ts.
const DRIVER = 'Only packages/db talks to the driver. Take a Db or a TenantTx as a parameter.';
const CONTEXT = 'Only packages/db sets the tenant, a role or a session setting.';
const SQL_TEXT = 'Values are parameters (sql`… ${value}`), and names come from a constant map.';
// pg and what is built on it (not pg-boss); of kysely, everything that is no helper.
const DRIVER_MODULE = String.raw`^(pg([/-](?!boss).*)?|postgres|kysely(\/(?!helpers\/).*)?)$`;
const DRIVER_SELECTORS = [
  `ImportExpression[source.value=/${DRIVER_MODULE}/]`,
  `CallExpression[callee.name='require'][arguments.0.value=/${DRIVER_MODULE}/]`,
];
const SETTING = String.raw`/(?<![\w$])(set_config|SET_CONFIG)(?![\w$])|app\.(tenant|user)_id|\b(SET\s+(LOCAL|ROLE|SESSION)|set\s+(local|role|session))\b/`;
const CONTEXT_SELECTORS = [`Literal[value=${SETTING}]`, `TemplateElement[value.raw=${SETTING}]`];
// A name that is written here, or looked up in a constant: never one that came from outside.
const NOT_FIXED =
  ':not(Literal):not(MemberExpression[computed=true][object.name=/^[A-Z][A-Z0-9_]*$/])';
const ANY_NAME = `> .arguments${NOT_FIXED}`;
const FIRST_NAME = `> .arguments:first-child${NOT_FIXED}`;
const SQL_TEXT_SELECTORS = [
  "MemberExpression[object.name='sql'][property.name=/^(raw|lit)$/]",
  "MemberExpression[object.name='sql'][computed=true]",
  "CallExpression[callee.name='sql']",
  `CallExpression[callee.object.name='sql'][callee.property.name=/^(id|ref|table)$/] ${ANY_NAME}`,
  `CallExpression[callee.object.property.name='dynamic'][callee.property.name=/^(ref|table)$/] ${ANY_NAME}`,
  // Kysely writes the name of a function into the SQL text as it is. (`vi.fn` is a mock.)
  `CallExpression[callee.property.name='fn']:not([callee.object.name='vi']) ${FIRST_NAME}`,
  `CallExpression[callee.property.value='fn'] ${FIRST_NAME}`,
  // Kysely's `fn` as a parameter or under another name. A plain callback named `fn` is neither.
  `:function[params.0.type='ObjectPattern'] CallExpression[callee.name='fn'] ${FIRST_NAME}`,
  "VariableDeclarator > ObjectPattern > Property[key.name='fn']",
  "VariableDeclarator > MemberExpression.init[property.name='fn']:not([object.name='vi'])",
  "AssignmentExpression > MemberExpression.right[property.name='fn']:not([object.name='vi'])",
  ":function > ObjectPattern.params > Property[key.name='fn']:not([value.name='fn'])",
  `CallExpression[callee.object.property.name='fn'][callee.property.name='agg'] ${FIRST_NAME}`,
  `CallExpression[callee.object.name='fn'][callee.property.name='agg'] ${FIRST_NAME}`,
  `CallExpression[callee.property.value='agg'] ${FIRST_NAME}`,
  // Another name for `sql` would hide it from the selectors above.
  "ImportSpecifier[imported.name='sql']:not([local.name='sql'])",
  "VariableDeclarator[init.name='sql']",
  // They take a query that Kysely did not build. A query runs by its own `execute`.
  'MemberExpression[property.name=/^(executeQuery|getExecutor)$/]',
];

// `@aibos/db/bootstrap` stops at the package that may import it: `boundaries` sees who imports it,
// not who gets it from there. The functions are called and nothing else, so they cannot be exported
// under any name or in any wrapper. scripts/ci/__tests__/bootstrap-exports.test.ts checks the
// entries of all packages by type.
const BOOTSTRAP =
  'What opens a database or issues a tenant context is only called, never passed on or exported.';
const BOOTSTRAP_NAMES = '/^(createDb|createAuthDb|createQueueDatabase|issueTenantContext)$/';
const BOOTSTRAP_MODULE = '/^@aibos.db.bootstrap$/';
const BOOTSTRAP_SELECTORS = [
  `ExportNamedDeclaration[source.value=${BOOTSTRAP_MODULE}]`,
  `ExportAllDeclaration[source.value=${BOOTSTRAP_MODULE}]`,
  `ImportDeclaration[source.value=${BOOTSTRAP_MODULE}] > ImportNamespaceSpecifier`,
  `ImportExpression[source.value=${BOOTSTRAP_MODULE}]`,
  `CallExpression[callee.name='require'][arguments.0.value=${BOOTSTRAP_MODULE}]`,
  `ImportSpecifier[imported.name='createDb']:not([local.name='createDb'])`,
  `ImportSpecifier[imported.name='createAuthDb']:not([local.name='createAuthDb'])`,
  `ImportSpecifier[imported.name='createQueueDatabase']:not([local.name='createQueueDatabase'])`,
  `ImportSpecifier[imported.name='issueTenantContext']:not([local.name='issueTenantContext'])`,
  `Identifier[name=${BOOTSTRAP_NAMES}]:not(CallExpression > .callee):not(ImportSpecifier > Identifier)`,
];

// The same entry serves packages that open tenants and none that ask who somebody is.
const PRE_LOGIN = 'Only packages/identity and apps/server work before a tenant is chosen.';
const PRE_LOGIN_SELECTORS = [
  `ImportDeclaration[source.value=${BOOTSTRAP_MODULE}] > ImportSpecifier[imported.name=/^(createAuthDb|AuthDb|AuthTx)$/]`,
];

// The pool of the job library reaches the jobs of every tenant: made once, given to the worker.
const QUEUE = 'Only apps/server opens the database of the job queue; the worker takes it as given.';
const QUEUE_SELECTORS = [
  `ImportDeclaration[source.value=${BOOTSTRAP_MODULE}] > ImportSpecifier[imported.name='createQueueDatabase']`,
];

const messages = (selectors, message) => selectors.map((selector) => ({ selector, message }));
const DATABASE = ['packages/db/**'];
/** What sets the tenant or tests that: the two packages, and nothing else. */
const DATABASE_AND_GATE = [...DATABASE, 'packages/testing/**'];
/** Who may use the pre-login role and the job queue: as above, the server, and test files. */
const COMPOSES = [...DATABASE_AND_GATE, 'apps/server/**', '**/*.{test,spec}.*'];

/** Later blocks replace the whole rule, so each one lists everything that applies to its files. */
const syntax = (extensions, selectors) => {
  const files = [`{apps,packages,modules}/**/*.{${extensions}}`];
  // What a file loads is restricted in poc/ as well; the database restrictions are not.
  const loading = [`{apps,packages,modules,poc}/**/*.{${extensions}}`];
  const loads = messages(selectors, UNSEEN);
  const driver = [
    ...messages(DRIVER_SELECTORS, DRIVER),
    ...messages(BOOTSTRAP_SELECTORS, BOOTSTRAP),
    ...messages(SERVER_SELECTORS, SERVER),
  ];
  const gate = [...messages(CONTEXT_SELECTORS, CONTEXT), ...messages(SQL_TEXT_SELECTORS, SQL_TEXT)];
  const preLogin = messages(PRE_LOGIN_SELECTORS, PRE_LOGIN);
  const queue = messages(QUEUE_SELECTORS, QUEUE);
  /** Of `files`, those under one directory. */
  const under = (directory) => [`${directory}/**/*.{${extensions}}`];
  const block = (ignores, restrictions, where = files) => ({
    files: where,
    ignores,
    rules: { 'no-restricted-syntax': ['error', ...restrictions] },
  });
  return [
    block([], loads, loading),
    block(DATABASE, [...loads, ...driver]),
    block(DATABASE_AND_GATE, [...loads, ...driver, ...gate]),
    block(COMPOSES, [...loads, ...driver, ...gate, ...preLogin, ...queue]),
    // Each may use one of the two: identity signs people in, the tests of events run a worker.
    block(COMPOSES, [...loads, ...driver, ...gate, ...queue], under('packages/identity')),
    block(COMPOSES, [...loads, ...driver, ...gate, ...preLogin], under('packages/events/test')),
  ];
};
const driverImports = {
  files: ['{apps,packages,modules}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  ignores: DATABASE,
  rules: {
    // Beside the core rule of the same name, which the loaders above use.
    '@typescript-eslint/no-restricted-imports': [
      'error',
      {
        paths: [
          { name: 'kysely', allowImportNames: ['sql'], allowTypeImports: true, message: DRIVER },
        ],
        patterns: [
          {
            // `kysely` itself is judged above.
            regex: DRIVER_MODULE.replace('^(', '^(?!kysely$)('),
            allowTypeImports: true,
            message: DRIVER,
          },
        ],
      },
    ],
  },
};
const loaderImports = (names) => [
  'error',
  { paths: names.map((name) => ({ name, message: UNSEEN })) },
];
const LOADER_NAMES = LOADERS.flatMap((name) => [name, `node:${name}`]);
const runtimeLoads = {
  files: ['{apps,packages,modules,poc}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  // No eslint comment can switch a rule off here: the restrictions would be worth nothing.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-eval': 'error',
    'no-new-func': 'error',
    'no-restricted-imports': loaderImports(LOADER_NAMES),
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
// The case of an address must not depend on where the server runs: a Turkish locale makes ı of I.
const localeCase = {
  files: ['packages/identity/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  rules: {
    'no-restricted-properties': [
      'error',
      ...['toLocaleLowerCase', 'toLocaleUpperCase'].map((property) => ({
        property,
        message: 'It follows the locale of the process. Use toLowerCase or toUpperCase.',
      })),
    ],
  },
};
// The one exception of poc/: this test runs `pnpm db:migrate` as a user would.
const pocMigrateTest = {
  files: ['poc/common/test/migrate.db.test.ts'],
  rules: {
    'no-restricted-imports': loaderImports(
      LOADER_NAMES.filter((name) => name !== 'node:child_process'),
    ),
  },
};
/** The loaders, and the modules that can listen: one rule, so one list of both. */
const serverRestrictions = (allowed = []) => [
  'error',
  {
    paths: [
      ...LOADER_NAMES.map((name) => ({ name, message: UNSEEN })),
      ...['fastify', 'http', 'node:http', 'https', 'node:https', 'http2', 'node:http2']
        .filter((name) => !allowed.includes(name))
        .map((name) => ({ name, message: SERVER })),
      // What only tells addresses apart and connects stays.
      ...['net', 'node:net'].map((name) => ({
        name,
        allowImportNames: ['isIP', 'BlockList', 'Socket', 'connect', 'AddressInfo'],
        message: SERVER,
      })),
      ...['tls', 'node:tls'].map((name) => ({
        name,
        allowImportNames: ['connect', 'TLSSocket', 'rootCertificates'],
        message: SERVER,
      })),
    ],
    // A file of the package is the package.
    patterns: [{ regex: '^fastify/', message: SERVER }],
  },
];
const serverImports = {
  files: ['{apps/server,packages,modules}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  // Tests make servers to test with: the `test` directory of a package, not any directory of that
  // name, which production code could import.
  ignores: [
    'apps/server/src/http/server.ts',
    '{apps/*,packages/*,modules/*}/test/**',
    '**/*.test.ts',
  ],
  rules: { 'no-restricted-imports': serverRestrictions() },
};
// The two fakes of the eval harness (loopback only, in the test-only package): `node:http` and
// nothing else of the list above.
const fakeServers = {
  files: [
    'packages/testing/src/eval/fake-model.ts',
    'packages/testing/src/eval/fake-external-service.ts',
  ],
  rules: { 'no-restricted-imports': serverRestrictions(['node:http']) },
};
// One build serves every installation: what differs is read from /config.json when the app starts
// (apps/web/src/config.ts), never compiled in. `import.meta` is read for its place alone, so that
// `import.meta.env` cannot be reached by another name either. Proven by
// scripts/ci/__tests__/web-lint.test.ts.
const BUILD_ENV =
  'Nothing of the build environment goes into the web bundle: read it from /config.json (src/config.ts).';
const OF_THE_PLACE = new Set(['url', 'dirname', 'filename']);
const webBuildEnv = {
  // contracts too: it is compiled into the web bundle.
  files: ['{apps/web,packages/contracts}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  plugins: {
    web: {
      rules: {
        'no-build-env': {
          meta: { type: 'problem', schema: [] },
          create: (context) => ({
            MetaProperty: (node) => {
              const { parent } = node;
              const allowed =
                parent.type === 'MemberExpression' &&
                !parent.computed &&
                OF_THE_PLACE.has(parent.property.name);
              if (!allowed) context.report({ node, message: BUILD_ENV });
            },
          }),
        },
      },
    },
  },
  rules: { 'web/no-build-env': 'error' },
};
// What the server writes goes through apps/server/src/logging.ts, which drops what must not be
// written; `console` would write anything. The web app writes nothing to the console either. Test files are left out by glob (`test/**` and
// `*.test.ts`): what they print is for whoever runs them. `no-console` sees a call, the global rule
// every other use of the name (an alias, destructuring, `globalThis.console`). Not seen: the
// console taken out of the global object by destructuring or a computed name, `process.stdout` and
// `process.stderr`, `node:util`. Proven by scripts/ci/__tests__/console-lint.test.ts.
const noConsole = {
  files: ['{apps/server,apps/web,packages/*}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  ignores: [
    '{apps/*,packages/*}/test/**',
    // The browser suite says what it ran; it ships with nothing.
    'apps/web/e2e/**',
    '**/*.test.ts',
    // Commands that print their result by design, one by one.
    'apps/server/src/list-routes.ts',
    'packages/db/src/migrate/cli.ts',
  ],
  rules: {
    'no-console': 'error',
    // It replaces the rule of `runtimeLoads` for these files, so it repeats that one's names.
    'no-restricted-globals': [
      'error',
      {
        globals: [
          ...['Worker', 'SharedWorker'].map((name) => ({ name, message: UNSEEN })),
          { name: 'console', message: 'Write through apps/server/src/logging.ts.' },
        ],
        checkGlobalObject: true,
      },
    ],
  },
};
// The organization tree is the authorization scope: `app.org_node` is written by its service alone,
// which checks the rules and records the change. Reading is free. A rule of its own, so that it
// stands beside the `no-restricted-syntax` lists above and replaces none. Not seen: a table name or
// a method name that arrives in a variable, one chosen by a conditional expression, `sql.table`,
// and code outside apps/, packages/ and modules/ (scripts/, poc/). Proven by
// scripts/ci/__tests__/tree-writes-lint.test.ts.
const TREE_WRITE =
  'Only packages/organization writes app.org_node: call its commands (packages/organization/README.md).';
// Between two words of a statement: space and comments. esquery cannot read a slash in a regex.
// A block comment never runs past its own end, so a text splits one way only: were there more, the
// time to fail would double with every comment.
const GAP = String.raw`(\s|\u002F\*([^*]|\*(?!\u002F))*\*\u002F|--[^\n]*\n)+`;
const DOT = String.raw`(${GAP})?\.(${GAP})?`;
const WRITE_STATEMENT = (tables) =>
  String.raw`\b(INSERT${GAP}INTO|UPDATE|DELETE${GAP}FROM|MERGE${GAP}INTO|TRUNCATE(${GAP}TABLE)?)${GAP}(ONLY${GAP})?("?app"?${DOT})?"?(${tables})\b`;
// Block comments nest in PostgreSQL, which no pattern follows: a text is matched as it is and with
// its comments taken out, so that neither way of reading it lets a write through.
const uncommented = (text) => {
  let depth = 0;
  let line = false;
  let left = '';
  for (const token of text.split(/(\/\*|\*\/|--|\n)/)) {
    if (line) {
      // The line end still parts the words around the comment.
      line = token !== '\n';
      if (!line) left += ' ';
    } else if (token === '/*') depth += 1;
    else if (depth > 0) depth -= token === '*/' ? 1 : 0;
    else if (token === '--') line = true;
    else left += token;
    if (depth === 0 && token === '*/') left += ' ';
  }
  return left;
};
const WRITERS = '/^(insertInto|replaceInto|updateTable|deleteFrom|mergeInto)$/';
// `db.updateTable(…)`, `db['updateTable'](…)` and db[`updateTable`](…).
const WRITE_METHOD = ['name', 'value', 'quasis.0.value.raw']
  .map((key) => `[callee.property.${key}=${WRITERS}]`)
  .join(', ');
const WRITE_CALL = `CallExpression:matches(${WRITE_METHOD})`;
// An argument as it is, or inside a list, `as const` or `satisfies`.
const WRAPPED =
  ':matches(ArrayExpression, TSAsExpression, TSSatisfiesExpression, TSTypeAssertion, TSNonNullExpression).arguments';

/**
 * The rule `<plugin>/no-write`: `tables` of schema `app` are written under `owner` alone, and by
 * the files of `ignores`. A rule of its own for each, so that they stand beside one another.
 */
const writtenBy = ({ plugin, tables, message, ignores }) => {
  const table = String.raw`/^\s*(app\s*\.\s*)?(${tables})($|\s)/`;
  const selectors = [
    `${WRITE_CALL} > Literal.arguments[value=${table}]`,
    `${WRITE_CALL} > TemplateLiteral.arguments > TemplateElement[value.raw=${table}]`,
    `${WRITE_CALL} > ${WRAPPED} Literal[value=${table}]`,
    `${WRITE_CALL} > ${WRAPPED} TemplateElement[value.raw=${table}]`,
  ];
  const statement = new RegExp(WRITE_STATEMENT(tables), 'i');
  const writes = (text) => statement.test(text) || statement.test(uncommented(text));
  return {
    files: ['{apps,packages,modules}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    ignores: [
      ...ignores,
      // The seed and the leak gate, which write rows of their own.
      'packages/testing/src/fixture/db-sink.ts',
      'packages/testing/src/leak-gate/**',
      '{apps/*,packages/*,modules/*}/test/**',
      '**/*.test.ts',
    ],
    plugins: {
      [plugin]: {
        rules: {
          'no-write': {
            meta: { type: 'problem', schema: [] },
            create: (context) => {
              const report = (node) => context.report({ node, message });
              return {
                ...Object.fromEntries(selectors.map((selector) => [selector, report])),
                // Statements written as text.
                Literal: (node) => {
                  if (typeof node.value === 'string' && writes(node.value)) report(node);
                },
                TemplateElement: (node) => {
                  if (writes(node.value.raw)) report(node);
                },
              };
            },
          },
        },
      },
    },
    rules: { [`${plugin}/no-write`]: 'error' },
  };
};
const treeWrites = writtenBy({
  plugin: 'tree',
  tables: 'org_node',
  message: TREE_WRITE,
  ignores: ['packages/organization/**'],
});
// Which modules a tenant may use and has switched on: each change is checked and recorded there.
const licenceWrites = writtenBy({
  plugin: 'licence',
  tables: 'entitlement|module_state',
  message:
    'Only packages/platform writes app.entitlement and app.module_state: call setEntitlement ' +
    "(the operator's command), enableModule or disableModule.",
  ignores: ['packages/platform/**'],
});
// Who may do what: each change is checked and recorded there.
const roleWrites = writtenBy({
  plugin: 'roles',
  tables: 'role|role_grant|role_assignment',
  message:
    'Only packages/authz writes app.role, app.role_grant and app.role_assignment: call its ' +
    'commands.',
  ignores: ['packages/authz/**'],
});
export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    // Generated output only: a source folder named coverage or .turbo is still linted.
    'coverage/',
    '.turbo/',
    '{apps,packages,modules,poc}/*/coverage/',
    '{apps,packages,modules,poc}/*/.turbo/',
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
  pocMigrateTest,
  driverImports,
  localeCase,
  serverImports,
  fakeServers,
  noConsole,
  treeWrites,
  licenceWrites,
  roleWrites,
  webBuildEnv,
  syntax('ts,tsx,mts,js,jsx,mjs', [...SELECTORS, ...MODULE_SELECTORS]),
  syntax('cjs,cts', [...SELECTORS, ...COMMONJS_SELECTORS]),
);
