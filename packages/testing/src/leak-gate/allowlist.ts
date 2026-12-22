/**
 * The only exceptions the catalog leak gate accepts (README.md). Each entry frees one named
 * object from the named rules and nothing else, and says why. Adding one needs the owner.
 */

/** Rules an entry may exempt. */
export const EXEMPTIBLE_RULES = [
  'tenant-column',
  'rls-enabled',
  'rls-forced',
  'policy-exact',
  'tenant-index',
  'composite-fk',
  'tenant-unique',
  'view-invoker',
  'definer-function',
  'owner',
  'auth-grants',
  'unknown-schema',
  'table-trigger',
  'table-rule',
  'extension',
  'extension-function',
] as const;

export type ExemptibleRule = (typeof EXEMPTIBLE_RULES)[number];

/** Every rule of the gate. Those not above have no exception at all. */
export type RuleId =
  | ExemptibleRule
  | 'runtime-grants'
  | 'default-privileges'
  | 'runtime-role'
  | 'language'
  | 'unknown-relation'
  | 'empty-catalog'
  | 'min-tenant-tables'
  | 'stale-allowlist';

/** The one policy a table has instead of the tenant policy. */
export interface ReplacementPolicy {
  name: string;
  roles: readonly string[];
  command: 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
  /** As `pg_get_expr` prints it with `search_path = pg_catalog, pg_temp`; null when absent. */
  using: string | null;
  check: string | null;
}

export interface AllowlistEntry {
  /**
   * Exactly as the violation names it: `schema`, `schema.table`, `schema.table.index_or_key`,
   * `schema.function(types)` or an extension name. No wildcards.
   */
  object: string;
  exempts: readonly ExemptibleRule[];
  reason: string;
  /** With `policy-exact` in `exempts`: the policy that must be there instead. */
  replacement?: ReplacementPolicy;
}

/** How many tenant tables the real schema has at least. It may only grow. */
export const MIN_TENANT_TABLES: number = 0;

const JOURNAL = 'Migration journal of the runner: no tenant data, no application role can use it';

const journalTable = (table: string): AllowlistEntry[] => [
  {
    object: `migrations.${table}`,
    exempts: ['tenant-column', 'rls-enabled', 'rls-forced', 'policy-exact', 'tenant-index'],
    reason: JOURNAL,
  },
  { object: `migrations.${table}.${table}_pkey`, exempts: ['tenant-unique'], reason: JOURNAL },
];

export const ALLOWLIST: readonly AllowlistEntry[] = [
  { object: 'migrations', exempts: ['unknown-schema'], reason: JOURNAL },
  ...journalTable('file_hash'),
  ...journalTable('kysely_migration'),
  ...journalTable('kysely_migration_lock'),
];
