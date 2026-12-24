// Module boundaries. Source of truth: "Önerilen paket haritası" in docs/roadmap/M1_BACKLOG.md.
// Every rule is proven to fail by scripts/ci/boundaries.test.ts.

const PLATFORM = [
  'config',
  'db',
  'registry',
  'events',
  'audit',
  'platform',
  'identity',
  'organization',
  'authz',
  'query',
];
const OTHER_PACKAGES = ['contracts', 'ai-ports', 'ai-core', 'model-gateway', 'testing'];

// A target is matched by its resolved path and, in case it does not resolve (for example an
// undeclared dependency), by its package name.
const packages = (...names) => [
  `^packages/(${names.join('|')})/`,
  `^@aibos/(${names.join('|')})($|/)`,
];
const ANY_MODULE = ['^modules/', '^@aibos/module-'];
const ANY_RUNTIME = ['^packages/runtime-', '^@aibos/runtime-'];
const AI = [...packages('ai-ports', 'ai-core', 'model-gateway'), ...ANY_RUNTIME];
const WORKSPACE = ['^(apps|packages|modules|poc)/', '^@aibos/'];
// Who may import packages/testing is decided by `testing-only-from-tests` alone.
const TESTING = packages('testing');
// The helpers of a package's tests.
const TEST_DIRECTORY = '^(apps|packages|modules)/[^/]+/test/';
const TEST_FILE = '\\.(test|spec)\\.[cm]?[jt]sx?$';

// Subpath entries a package declares besides its root. Each needs a rule saying who may use it.
const SUBPATH_ENTRIES = [
  '^packages/db/src/(bootstrap|migrate|test-support)/index\\.ts$',
  '^packages/identity/src/better-auth/index\\.ts$',
  '^packages/events/src/worker/index\\.ts$',
];
// The migration check is test tooling that lives with the other CI scripts.
const MIGRATION_CHECK = '^scripts/ci/check-migrations/';
const LEAK_GATE = '^packages/testing/(src|test)/leak-gate/';
// The part of the gate that sets no tenant context: the route suite, which other tests run.
const ROUTE_GATE = '^packages/testing/src/leak-gate/routes\\.ts$';
// Those that may import it: the public entry of testing and the probe, which the suite is given.
const ROUTE_GATE_IMPORTERS = '^packages/testing/src/(index|database/tenant-probe)\\.ts$';
// What the route leak suite runs in: helpers of the server's tests, by name. No production file may
// import them (`no-test-from-production`). The world opens a database; the fixtures do not.
const ROUTE_WORLD = '^apps/server/test/support/route-world\\.ts$';
const ROUTE_FIXTURES = '^apps/server/test/[a-z-]+\\.fixtures\\.ts$';
// The one file of poc/ that runs the catalog audit, and what of the gate it may import for that.
// The audit only reads; the parts that set a tenant context stay out of its reach.
const POC_AUDIT = '^poc/common/test/catalog-audit\\.db\\.test\\.ts$';
const CATALOG_AUDIT = '^packages/testing/src/leak-gate/(catalog|allowlist)\\.ts$';
// The authentication library, resolved or not, and the one place that may know it (ADR-0014).
const AUTH_LIBRARY = ['(^|/)node_modules/@?better-auth/', '^@?better-auth($|/)'];
const AUTH_ADAPTER = '^packages/identity/src/better-auth/';
// `better-auth/{minimal,adapters,api,crypto,db}`: no entry that opens a database or migrates one.
const AUTH_LIBRARY_ENTRIES =
  '(^|/)node_modules/better-auth/dist/(auth/minimal|(adapters|api|crypto|db)/index)\\.(mjs|d\\.mts)$';
// `pnpm db:seed`: the one file that puts the test package and the adapter together. By its exact
// path in the two rules that would refuse that, and held to a closed list and to itself below.
const SEED = '^scripts/dev/seed\\.ts$';
const SEED_TEST = '^scripts/dev/seed\\.db\\.test\\.ts$';
const SEED_USES = '^packages/((testing|config|identity)/src|identity/src/better-auth)/index\\.ts$';
// The job library, resolved or not, and the one package that may know it.
const QUEUE_LIBRARY = ['(^|/)node_modules/pg-boss/', '^pg-boss($|/)'];
const EVENTS = '^packages/events/';
const EVENT_WORKER = '^packages/events/src/worker/';
// The agent and model SDKs, this list and nowhere else: a package name, or a scope with its slash.
const AI_SDKS = ['ai', '@ai-sdk/', '@anthropic-ai/'];
const AI_SDK = AI_SDKS.map((name) => (name.endsWith('/') ? `${name}[^/]+` : name)).join('|');
// Resolved, also by a relative path through node_modules, or not.
const AI_SDK_PATHS = [`(^|/)node_modules/(${AI_SDK})/`, `^(${AI_SDK})($|/)`];
const SDK_ADAPTERS = '^poc/runtime-[^/]+/';
const entry = (name) => [`^packages/db/src/${name}/`, `^@aibos/db/${name}($|/)`];

const rule = (name, comment, from, to) => ({ name, comment, severity: 'error', from, to });

/** Closed list: `from` may import no workspace code other than `allowed` and its own. */
const onlyMayUse = (name, comment, fromPath, allowed) =>
  rule(
    name,
    comment,
    { path: fromPath },
    { path: WORKSPACE, pathNot: ['^$1/', ...TESTING, ...allowed] },
  );

module.exports = {
  forbidden: [
    onlyMayUse('web-allowed-deps', 'apps/web may use contracts only.', '^(apps/web)/', [
      ...packages('contracts'),
    ]),
    onlyMayUse(
      'poc-allowed-deps',
      // config: createDb takes its password as a Secret.
      'poc/ may use testing, contracts, ai-ports, db, config and its own packages.',
      // No trailing slash: a file directly under poc/ is held to the list as well.
      '^(poc/[^/]+)',
      [...packages('contracts', 'ai-ports', 'db', 'config'), '^poc/', '^@aibos/poc-'],
    ),
    rule(
      'poc-no-code-outside-workspace',
      'poc/ imports no local code from elsewhere: it would bypass the rules.',
      { path: '^poc/' },
      {
        pathNot: ['^(apps|packages|modules|poc)/', '(^|/)node_modules/', '^@aibos/'],
        dependencyTypesNot: ['core'],
        couldNotResolve: false,
      },
    ),
    rule(
      'poc-catalog-audit-only',
      'The catalog audit test of the PoC reaches the audit and its allow-list, nothing else inside a package.',
      { path: POC_AUDIT },
      {
        path: ['^(apps|packages|modules)/[^/]+/', '^@aibos/[^/]+/'],
        pathNot: [
          CATALOG_AUDIT,
          '^(apps|packages|modules)/[^/]+/src/index\\.ts$',
          ...SUBPATH_ENTRIES,
        ],
      },
    ),
    rule(
      'server-not-to-web',
      'The server never imports the web app.',
      { path: '^apps/server/' },
      { path: ['^apps/web/', '^@aibos/web($|/)'] },
    ),
    onlyMayUse(
      'module-allowed-deps',
      'Modules may use contracts, registry, db, authz, events and audit.',
      '^(modules/[^/]+)/',
      packages('contracts', 'registry', 'db', 'authz', 'events', 'audit'),
    ),
    rule(
      'module-not-to-ai',
      'Business modules know nothing about AI.',
      { path: '^modules/' },
      { path: AI },
    ),
    rule(
      'module-not-to-module',
      'A module never reaches into another module.',
      { path: '^modules/([^/]+)/' },
      { path: ANY_MODULE, pathNot: ['^modules/$1/', '^@aibos/module-$1($|/)'] },
    ),
    onlyMayUse(
      'ai-core-allowed-deps',
      'ai-core may use ai-ports, contracts, registry, query, authz, db and audit.',
      '^(packages/ai-core)/',
      packages('ai-ports', 'contracts', 'registry', 'query', 'authz', 'db', 'audit'),
    ),
    rule(
      'ai-core-not-to-module',
      'ai-core is module-agnostic.',
      { path: '^packages/ai-core/' },
      { path: ANY_MODULE },
    ),
    onlyMayUse(
      'runtime-allowed-deps',
      'Runtime adapters may use ai-ports and contracts only.',
      '^(packages/runtime-[^/]+)/',
      packages('ai-ports', 'contracts'),
    ),
    onlyMayUse(
      'model-gateway-allowed-deps',
      'model-gateway may use ai-ports, contracts, db and config.',
      '^(packages/model-gateway)/',
      packages('ai-ports', 'contracts', 'db', 'config'),
    ),
    onlyMayUse(
      'platform-allowed-deps',
      'Platform packages may use contracts and each other.',
      `^(packages/(${PLATFORM.join('|')}))/`,
      packages('contracts', ...PLATFORM),
    ),
    rule(
      'platform-not-to-module',
      'Platform packages never depend on modules.',
      { path: packages(...PLATFORM)[0] },
      { path: ANY_MODULE },
    ),
    rule(
      'platform-not-to-ai',
      'Platform packages never depend on AI packages.',
      { path: packages(...PLATFORM)[0] },
      { path: AI },
    ),
    onlyMayUse(
      'contracts-is-leaf',
      'contracts is shared with the browser and depends on no workspace code.',
      '^(packages/contracts)/',
      [],
    ),
    onlyMayUse(
      'ai-ports-allowed-deps',
      'ai-ports may use contracts only.',
      '^(packages/ai-ports)/',
      packages('contracts'),
    ),
    rule(
      'ai-ports-no-library',
      'ai-ports is types of our own: it imports contracts and nothing else, no npm package.',
      { path: '^packages/ai-ports/' },
      { pathNot: ['^packages/(ai-ports|contracts)/', '^@aibos/contracts($|/)'] },
    ),
    rule(
      'unlisted-package',
      'A new package must get a boundary rule before it may use workspace code.',
      {
        path: '^((apps|packages)/[^/]+)/',
        pathNot: [
          '^apps/(server|web)/',
          packages(...PLATFORM, ...OTHER_PACKAGES)[0],
          ANY_RUNTIME[0],
        ],
      },
      { path: WORKSPACE, pathNot: ['^$1/', ...TESTING] },
    ),
    rule(
      'no-code-outside-workspace',
      'Apps, packages and modules import no local code from elsewhere: it would bypass the rules.',
      { path: '^(apps|packages|modules)/' },
      {
        pathNot: ['^(apps|packages|modules)/', '(^|/)node_modules/', '^@aibos/'],
        dependencyTypesNot: ['core'],
        couldNotResolve: false,
      },
    ),
    rule(
      'no-test-from-production',
      'Test files may use test-only code, so production code must not import them.',
      { pathNot: [TEST_FILE, TEST_DIRECTORY] },
      { path: [TEST_FILE, TEST_DIRECTORY] },
    ),
    rule(
      'testing-only-from-tests',
      'packages/testing is a test-only dependency.',
      { pathNot: [TEST_FILE, '^packages/testing/', '^poc/', SEED, ROUTE_WORLD, ROUTE_FIXTURES] },
      { path: TESTING },
    ),
    rule(
      'seed-allowed-deps',
      'scripts/dev/seed.ts uses the public entries of testing, config and identity, and the adapter.',
      { path: SEED },
      { pathNot: SEED_USES, dependencyTypesNot: ['core'] },
    ),
    rule(
      'seed-not-imported',
      'What scripts/dev/seed.ts may import is for that file alone: nothing gets it from there.',
      { pathNot: SEED_TEST },
      { path: SEED },
    ),
    rule(
      'db-bootstrap-restricted',
      'Whoever opens the database or issues a tenant context can act as any tenant.',
      {
        pathNot: [
          TEST_FILE,
          '^apps/server/',
          '^poc/',
          '^packages/(identity|platform|events|testing)/',
          // Its own files; never the root entry, which every package may import.
          '^packages/db/(src/bootstrap|test)/',
        ],
      },
      { path: entry('bootstrap') },
    ),
    rule(
      'auth-library-restricted',
      'Better Auth stays behind the port: only its adapter in packages/identity imports it.',
      { pathNot: AUTH_ADAPTER },
      { path: AUTH_LIBRARY },
    ),
    rule(
      'auth-adapter-restricted',
      'Whoever has the adapter can open sessions: only the composition root makes one.',
      { pathNot: [TEST_FILE, '^apps/server/', AUTH_ADAPTER, SEED] },
      { path: [AUTH_ADAPTER, '^@aibos/identity/better-auth($|/)'] },
    ),
    rule(
      'auth-library-entries',
      'The adapter gives the library its database: no entry that opens or migrates one itself.',
      { path: AUTH_ADAPTER },
      { path: AUTH_LIBRARY, pathNot: AUTH_LIBRARY_ENTRIES },
    ),
    rule(
      'queue-library-restricted',
      'The job library stays behind packages/events: publishEvent and the worker.',
      { pathNot: EVENTS },
      { path: QUEUE_LIBRARY },
    ),
    rule(
      'ai-sdk-restricted',
      'An agent or model SDK stays behind the port: only a runtime adapter imports it.',
      { pathNot: SDK_ADAPTERS },
      { path: AI_SDK_PATHS },
    ),
    rule(
      'event-worker-restricted',
      'Whoever starts a worker holds the jobs of every tenant: only the composition root does.',
      // Nor the root entry of its own package, which modules import.
      { pathNot: [TEST_FILE, '^apps/server/', EVENT_WORKER, '^packages/events/test/'] },
      { path: [EVENT_WORKER, '^@aibos/events/worker($|/)'] },
    ),
    rule(
      'leak-gate-restricted',
      'The leak gate sets any tenant context it likes: nothing else may use it, tests included.',
      // What POC_AUDIT may reach is said by `poc-catalog-audit-only`.
      { pathNot: [LEAK_GATE, POC_AUDIT] },
      { path: [LEAK_GATE, '^@aibos/testing/.*leak-gate'], pathNot: ROUTE_GATE },
    ),
    rule(
      'route-gate-importers',
      'The route suite is reached through the public entry of testing, not from any file.',
      { pathNot: [LEAK_GATE, ROUTE_GATE_IMPORTERS] },
      { path: ROUTE_GATE },
    ),
    rule(
      'route-gate-standalone',
      'Tests may use the route suite, so it reaches no other part of the gate and no database.',
      { path: ROUTE_GATE },
      {
        path: [
          LEAK_GATE,
          '^packages/testing/src/database/',
          '^packages/db/',
          '^@aibos/db($|/)',
          '(^|/)node_modules/(pg|kysely)/',
        ],
      },
    ),
    rule(
      'db-migrate-restricted',
      'The migration runner is for apps/server, packages/testing and the migration check.',
      {
        pathNot: [
          '^apps/server/',
          '^packages/testing/',
          MIGRATION_CHECK,
          // Its own files, and the parts of packages/db built on it; never the root entry.
          '^packages/db/(src/(migrate|test-support)|test)/',
        ],
      },
      { path: entry('migrate') },
    ),
    rule(
      'db-test-support-restricted',
      'Scratch databases are for test files, packages/testing and the migration check.',
      {
        pathNot: [
          TEST_FILE,
          '^packages/testing/',
          '^poc/',
          MIGRATION_CHECK,
          '^packages/db/(src/test-support|test)/',
          // The helpers its tests share; no production file may import them.
          '^packages/(identity|events)/test/support/',
          ROUTE_WORLD,
        ],
      },
      { path: entry('test-support') },
    ),
    rule(
      'no-poc-imports',
      'Proof-of-concept code is throwaway; nothing depends on it.',
      { pathNot: '^poc/' },
      { path: ['^poc/', '^@aibos/poc($|[-/])'] },
    ),
    rule(
      'no-deep-import',
      "Only another package's public entry (src/index.ts) or a declared subpath may be imported.",
      { path: '^((apps|packages|modules|poc)/[^/]+)', pathNot: POC_AUDIT },
      {
        path: ['^(apps|packages|modules)/[^/]+/', '^@aibos/[^/]+/'],
        pathNot: ['^$1/', '^(apps|packages|modules)/[^/]+/src/index\\.ts$', ...SUBPATH_ENTRIES],
      },
    ),
    rule(
      'no-relative-cross-package',
      'Import other packages by name, never by relative path.',
      { path: '^((apps|packages|modules|poc)/[^/]+)', pathNot: POC_AUDIT },
      { path: '^(apps|packages|modules)/', pathNot: '^$1/', dependencyTypes: ['local'] },
    ),
    rule('no-circular', 'Circular dependencies are not allowed.', {}, { circular: true }),
    rule(
      'no-unresolvable',
      'Every import must resolve; declare the dependency in package.json.',
      {},
      { couldNotResolve: true },
    ),
  ],
  options: {
    // Type-only imports count: a type is still a dependency.
    tsPreCompilationDeps: true,
    doNotFollow: { path: '(^|/)node_modules/' },
    // Generated output only, at the repository root and directly under a package root: a source
    // folder with the same name is still checked.
    exclude: {
      path: [
        '^\\.superpowers($|/)',
        '^(\\.turbo|coverage)/',
        '^(apps|packages|modules|poc)/[^/]+/(\\.turbo|coverage)/',
      ],
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'node', 'default'],
    },
  },
};
