/**
 * The only exceptions the catalog leak gate accepts (README.md). An entry frees one named object
 * from the named rules and nothing else, states what replaces them, and says why. Adding one
 * needs the owner.
 */

/** Rules an entry may exempt. */
export const EXEMPTIBLE_RULES = [
  'tenant-column',
  'rls-enabled',
  'rls-forced',
  'policy-exact',
  'tenant-index',
  'tenant-primary-key',
  'composite-fk',
  'tenant-unique',
  'view-invoker',
  'definer-function',
  'executable-function',
  'owner',
  'auth-grants',
  'unknown-schema',
  'table-trigger',
  'table-rule',
  'extension',
  'extension-function',
  'event-trigger',
  'foreign-data-wrapper',
  'foreign-server',
  'publication',
  'subscription',
] as const;

export type ExemptibleRule = (typeof EXEMPTIBLE_RULES)[number];

/** Every rule of the gate. Those not above have no exception at all. */
export type RuleId =
  | ExemptibleRule
  | 'runtime-grants'
  | 'default-privileges'
  | 'runtime-role'
  | 'role-membership'
  | 'unknown-role'
  | 'unknown-grantee'
  | 'exact-privileges'
  | 'exact-definition'
  | 'fk-action'
  | 'library-schema'
  | 'language'
  | 'unknown-relation'
  | 'empty-catalog'
  | 'min-tenant-tables'
  | 'stale-allowlist';

/** An application object a replacement policy runs, fixed to its present definition. */
export interface PinnedCode {
  /** As the violation prints it: `function app.name(types)`. */
  object: string;
  /** Of `pg_get_functiondef` with `search_path = pg_catalog, pg_temp`; the violation prints it. */
  sha256: string;
}

/** One policy a table has instead of the tenant policy. */
export interface ReplacementPolicy {
  name: string;
  roles: readonly string[];
  command: 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
  permissive: boolean;
  /** As `pg_get_expr` prints it with `search_path = pg_catalog, pg_temp`; null when absent. */
  using: string | null;
  check: string | null;
  /** Every function it runs, and every function those run. */
  code?: readonly PinnedCode[];
}

/**
 * Everything each application role may effectively do with the object: `SELECT`, `INSERT`,
 * `UPDATE`, `DELETE` (a column grant as `SELECT(id,name)`), `USAGE`, `CREATE` or `EXECUTE`.
 */
export interface RolePrivileges {
  app_runtime: readonly string[];
  app_auth: readonly string[];
}

export interface AllowlistEntry {
  /**
   * Exactly as the violation names it: `schema`, `schema.table`, `schema.table.index_or_key`,
   * `schema.function(types)`, or the name of an extension, trigger, server or publication.
   * No wildcards, and one entry per object.
   */
  object: string;
  exempts: readonly ExemptibleRule[];
  reason: string;
  /** With `policy-exact` in `exempts`: the table holds exactly these policies. */
  replacement?: readonly ReplacementPolicy[];
  /**
   * Required with `tenant-column`, `policy-exact`, `rls-enabled`, `view-invoker`,
   * `definer-function`, `executable-function` and `auth-grants`.
   */
  privileges?: RolePrivileges;
  /**
   * Required with `definer-function` and `executable-function`: the function as it was reviewed,
   * of `pg_get_functiondef` with `search_path = pg_catalog, pg_temp`. The violation prints it.
   */
  sha256?: string;
}

/**
 * A schema whose tables a library creates and names (partitions by date, for one). Its tables
 * carry no tenant rules; in exchange the privileges on all of them are exact, there is no
 * `SECURITY DEFINER` function, everything is `app_owner`'s, no view reads another schema, no
 * table has a `tenant_id` column and no foreign key or partition crosses its boundary.
 * Nothing about schema `app` changes.
 */
export interface LibrarySchemaEntry {
  kind: 'library-schema';
  /** One exact schema name. */
  schema: string;
  reason: string;
  /** On every table and view of the schema. A partition may also hold nothing. */
  tables: RolePrivileges;
  /** On every sequence of the schema: `USAGE` or nothing. */
  sequences: RolePrivileges;
}

export type AllowlistItem = AllowlistEntry | LibrarySchemaEntry;

/** How many tenant tables the real schema has at least. It may only grow. */
export const MIN_TENANT_TABLES: number = 0;

const JOURNAL = 'Migration journal of the runner: no tenant data, no application role can use it';

const journalTable = (table: string): AllowlistEntry[] => [
  {
    object: `migrations.${table}`,
    exempts: [
      'tenant-column',
      'rls-enabled',
      'rls-forced',
      'policy-exact',
      'tenant-index',
      'tenant-primary-key',
    ],
    reason: JOURNAL,
    privileges: { app_runtime: [], app_auth: [] },
  },
  { object: `migrations.${table}.${table}_pkey`, exempts: ['tenant-unique'], reason: JOURNAL },
];

/** infra/compose/initdb/per-database/database.sql; used by `withTenantTx` alone. */
const TENANT_OPENER: AllowlistEntry = {
  object: 'app.open_tenant_transaction(uuid, text)',
  exempts: ['definer-function', 'executable-function'],
  reason:
    'Sets the tenant of a transaction, once: app_runtime may not call set_config itself, so that ' +
    'no query given as text can change the tenant',
  privileges: { app_runtime: ['EXECUTE'], app_auth: [] },
  sha256: '46fb03f0aa0245a659119fe5e3e1b8c5a87cfbe430b4e83ecf127f0894e88f9b',
};

export const ALLOWLIST: readonly AllowlistItem[] = [
  TENANT_OPENER,
  { object: 'migrations', exempts: ['unknown-schema'], reason: JOURNAL },
  ...journalTable('file_hash'),
  ...journalTable('kysely_migration'),
  ...journalTable('kysely_migration_lock'),
];

/**
 * A function or view that rightly shows the same to everyone, also without a tenant. The
 * behaviour gate reports every other one that shows anything to a tenant without rows.
 */
export interface GlobalResult {
  /** As the finding names it: `schema.view` or `schema.function(types)`. */
  object: string;
  reason: string;
}

export const GLOBAL_RESULTS: readonly GlobalResult[] = [];

/**
 * A function the indirect part of the behaviour gate does not call, because it needs arguments,
 * and the test that tries it instead.
 */
export interface TriedElsewhere {
  object: string;
  test: string;
}

export const TRIED_ELSEWHERE: readonly TriedElsewhere[] = [
  { object: TENANT_OPENER.object, test: 'packages/db/test/opener.db.test.ts' },
];
