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
  'fk-cascade',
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
  | 'needed-builtin'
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

/** One trigger as it was reviewed. Both strings are printed by the violation. */
export interface PinnedTrigger {
  /**
   * Of `pg_get_triggerdef` with `search_path = pg_catalog, pg_temp`: the table, the name, the
   * events, their timing and level, any condition, and the function.
   */
  definition: string;
  /** Of `pg_get_functiondef` of its function, which covers its body, settings and rights. */
  sha256: string;
}

/**
 * Everything each application role may effectively do with the object: `SELECT`, `INSERT`,
 * `UPDATE`, `DELETE` (a column grant as `SELECT(id,name)`), `USAGE`, `CREATE` or `EXECUTE`.
 */
export interface RolePrivileges {
  app_runtime: readonly string[];
  app_auth: readonly string[];
  app_queue: readonly string[];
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
   * `definer-function`, `executable-function` and `auth-grants`. Of a global table `SELECT`,
   * `INSERT` and `UPDATE` name their columns: one that is added later is nobody's until it is here.
   */
  privileges?: RolePrivileges;
  /**
   * Required with `definer-function` and `executable-function`: the function as it was reviewed,
   * of `pg_get_functiondef` with `search_path = pg_catalog, pg_temp`. The violation prints it.
   */
  sha256?: string;
  /**
   * Required with `table-trigger`: the trigger as it was reviewed, enabled for ordinary sessions.
   * A name alone would let anything run under it.
   */
  trigger?: PinnedTrigger;
  /**
   * With `tenant-column` in `exempts`, for a table that is still a tenant's but says so in another
   * column: the tenant root, where it is `id`. It must be a `uuid` and the whole primary key, and a
   * foreign key to the table must pair it with `tenant_id`. The table counts as a tenant table and
   * the behaviour gate tries it like every other one. Without this the table is global.
   */
  isolation?: string;
  /**
   * For a table that has a `tenant_id` and still belongs to a person, whatever the tenant: the
   * column that says to whom, a `uuid NOT NULL`. The entry replaces the tenant policy by policies for
   * `app_auth` alone, each of them `personCondition` of that very column, and gives the other
   * roles nothing. The behaviour gate tries it as that person instead of as a
   * tenant (shared.ts), and it does not count as a tenant table.
   */
  person?: string;
  /**
   * With `tenant-column` in `exempts`, for a global table that every tenant reads whole, as a list
   * of codes: `app_runtime` reads the columns it names, the first of which is a key, and no
   * application role does anything else. The behaviour gate holds it to exactly that (shared.ts).
   */
  lookup?: true;
}

/** One table of a library's schema, reviewed by itself. */
export interface LibraryTable {
  name: string;
  /** As in `AllowlistEntry`: also for single columns. */
  privileges: RolePrivileges;
  /** Exactly these. None: no role but a superuser sees a row. */
  policies: readonly ReplacementPolicy[];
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
  /**
   * On every table and view of the schema; a partition may also hold nothing. Or, where the tables
   * are known, the closed list of them: each is there, with row-level security enabled and forced,
   * and nothing else is.
   */
  tables: RolePrivileges | readonly LibraryTable[];
  /** On every sequence of the schema: `USAGE` or nothing. */
  sequences: RolePrivileges;
}

export type AllowlistItem = AllowlistEntry | LibrarySchemaEntry;

/** How many tenant tables the real schema has at least. It may only grow. */
export const MIN_TENANT_TABLES: number = 10;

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
    privileges: { app_runtime: [], app_auth: [], app_queue: [] },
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
  privileges: { app_runtime: ['EXECUTE'], app_auth: [], app_queue: [] },
  sha256: '46fb03f0aa0245a659119fe5e3e1b8c5a87cfbe430b4e83ecf127f0894e88f9b',
};

/** The same file; used by `withUserTx` alone. */
const USER_OPENER: AllowlistEntry = {
  object: 'app.open_user_transaction(uuid)',
  exempts: ['definer-function', 'executable-function', 'auth-grants'],
  reason:
    'Names the person of a transaction before a tenant is chosen, once: app_auth may not call ' +
    'set_config itself, for the same reason as app_runtime (ADR-0025)',
  privileges: { app_runtime: [], app_auth: ['EXECUTE'], app_queue: [] },
  sha256: '43db91d09c83ce14ea8f1d5aa693a3fc8b41f27ecaa38385e164f8271d4f30b8',
};

/** packages/organization/migrations, and packages/authz for its topic; the one advisory lock. */
const TENANT_LOCK: AllowlistEntry = {
  object: 'app.try_lock_tenant_topic(text)',
  exempts: ['definer-function', 'executable-function'],
  reason:
    'Locks a topic of the closed list for the tenant of the transaction: app_runtime may not call ' +
    'the advisory lock functions, with which it could hold any key',
  privileges: { app_runtime: ['EXECUTE'], app_auth: [], app_queue: [] },
  sha256: 'a2f9d2ba3f342b2c020e2833f2607265ae761d350176d8b29075e1ee5d8819ce',
};

/** As PostgreSQL prints the conditions of the policies below. */
const setting = (name: string) =>
  `( SELECT (NULLIF(current_setting('${name}'::text, true), ''::text))::uuid AS "nullif")`;
/** The rows of the person a transaction was opened for. */
export const personCondition = (column: string): string =>
  `(${column} = ${setting('app.user_id')})`;
/** No tenant and no person: the policy of app.membership for the same role says which are found. */
const memberExists = (condition: string) =>
  `(EXISTS ( SELECT\n   FROM app.membership m\n  WHERE (m.${condition})))`;
const tenantPolicy = (column: string): ReplacementPolicy => ({
  name: 'tenant_isolation',
  roles: ['app_runtime'],
  command: 'ALL',
  permissive: true,
  using: `(${column} = ${setting('app.tenant_id')})`,
  check: `(${column} = ${setting('app.tenant_id')})`,
});

/**
 * A policy of the operator's command (`main.ts set-entitlement`), which runs as the owner: the one
 * tenant of its transaction, and only where that says it is the operator's.
 */
const operatorPolicy = (
  name: string,
  command: 'SELECT' | 'INSERT' | 'UPDATE',
  condition: string,
): ReplacementPolicy => ({
  name,
  roles: ['app_owner'],
  command,
  permissive: true,
  using: command === 'INSERT' ? null : condition,
  check: command === 'SELECT' ? null : condition,
});
/** Who somebody is and where they belong, which app_auth asks before there is a tenant (ADR-0025). */
const PRE_LOGIN: readonly AllowlistEntry[] = [
  {
    object: 'app',
    exempts: ['auth-grants'],
    reason: 'app_auth reaches the tables and the opener below; CREATE stays with app_owner',
    privileges: { app_runtime: ['USAGE'], app_auth: ['USAGE'], app_queue: [] },
  },
  {
    object: 'app.tenant',
    isolation: 'id',
    exempts: ['tenant-column', 'policy-exact', 'tenant-index', 'tenant-primary-key', 'auth-grants'],
    reason:
      'Tenant root: the row is the tenant, so its own id is the isolation column. app_auth reads ' +
      'what a person chooses a tenant by, of the tenants that person has a membership in. A tenant ' +
      'does not change its own status, slug or currency',
    replacement: [
      tenantPolicy('id'),
      {
        name: 'own_tenants',
        roles: ['app_auth'],
        command: 'SELECT',
        permissive: true,
        using: memberExists('tenant_id = tenant.id'),
        check: null,
      },
    ],
    privileges: {
      app_runtime: ['SELECT', 'INSERT', 'UPDATE(name,locale,version,updated_at)'],
      app_auth: ['SELECT(id,slug,name,locale,status)'],
      app_queue: [],
    },
  },
  {
    object: 'app.tenant.tenant_pkey',
    exempts: ['tenant-unique'],
    reason: 'Tenant root: the key is the isolation column itself',
  },
  {
    object: 'app.tenant.tenant_slug_key',
    exempts: ['tenant-unique'],
    reason:
      'A slug is an address, unique across tenants on purpose: whoever provisions a tenant learns ' +
      'that one is taken',
  },
  {
    object: 'app.app_user',
    exempts: ['tenant-column', 'policy-exact', 'tenant-index', 'tenant-primary-key', 'auth-grants'],
    reason:
      'Global: a person may belong to several tenants, and is looked up before one is chosen. No ' +
      'business data. A tenant reads who its members are, not how they sign in, and changes nobody. ' +
      'app_auth looks up and adds anyone, and changes the one person its transaction is for',
    replacement: [
      {
        name: 'look_up',
        roles: ['app_auth'],
        command: 'SELECT',
        permissive: true,
        using: 'true',
        check: null,
      },
      {
        name: 'sign_up',
        roles: ['app_auth'],
        command: 'INSERT',
        permissive: true,
        using: null,
        check: 'true',
      },
      {
        name: 'own_account',
        roles: ['app_auth'],
        command: 'UPDATE',
        permissive: true,
        using: `(id = ${setting('app.user_id')})`,
        check: `(id = ${setting('app.user_id')})`,
      },
      {
        name: 'tenant_members',
        roles: ['app_runtime'],
        command: 'SELECT',
        permissive: true,
        using: memberExists('user_id = app_user.id'),
        check: null,
      },
    ],
    privileges: {
      app_runtime: ['SELECT(id,email,display_name,status)'],
      app_auth: [
        'SELECT(id,email,display_name,status,auth_issuer,auth_subject,version)',
        'INSERT(id,email,display_name,status,auth_issuer,auth_subject,version)',
        'UPDATE(status,auth_issuer,auth_subject,version,updated_at)',
      ],
      app_queue: [],
    },
  },
  ...[
    ['app_user_pkey', 'Global table: the key of a person'],
    ['app_user_email_key', 'One person per address, whatever the tenant; only app_auth writes it'],
    [
      'app_user_auth_key',
      'One person per identity of the authentication port; only app_auth writes it',
    ],
  ].map(([key = '', reason = '']): AllowlistEntry => ({
    object: `app.app_user.${key}`,
    exempts: ['tenant-unique'],
    reason,
  })),
  {
    object: 'app.membership',
    exempts: ['policy-exact', 'auth-grants'],
    reason:
      'A tenant table of which app_runtime changes the status alone: whose membership it is stays, ' +
      'and so does the row. app_auth reads the memberships of the one person ' +
      'its transaction was opened for, and writes none',
    replacement: [
      tenantPolicy('tenant_id'),
      {
        name: 'own_memberships',
        roles: ['app_auth'],
        command: 'SELECT',
        permissive: true,
        using: `(user_id = ${setting('app.user_id')})`,
        check: null,
      },
    ],
    privileges: {
      app_runtime: ['SELECT', 'INSERT', 'UPDATE(status,version,updated_at)'],
      app_auth: ['SELECT(id,tenant_id,user_id,type,status)'],
      app_queue: [],
    },
  },
];

/** The tenant a session works in: a choice of a person, made before there is a tenant context. */
const ACTIVE_TENANT: readonly AllowlistEntry[] = [
  {
    object: 'app.active_tenant',
    person: 'user_id',
    exempts: ['policy-exact', 'tenant-index', 'tenant-primary-key', 'auth-grants'],
    reason:
      'Which tenant a session works in, by session: a row of the person, read and written before a ' +
      'tenant is chosen. app_auth reaches the rows of the one person its transaction was opened ' +
      'for and changes neither the session nor the person; app_runtime has nothing here',
    replacement: [
      {
        name: 'own_active_tenant',
        roles: ['app_auth'],
        command: 'ALL',
        permissive: true,
        using: personCondition('user_id'),
        check: personCondition('user_id'),
      },
    ],
    privileges: {
      app_runtime: [],
      app_auth: [
        'SELECT(session_ref,user_id,tenant_id,membership_id,expires_at)',
        'INSERT(session_ref,user_id,tenant_id,membership_id,expires_at)',
        'UPDATE(tenant_id,membership_id,selected_at)',
        'DELETE',
      ],
      app_queue: [],
    },
  },
  {
    object: 'app.active_tenant.active_tenant_pkey',
    exempts: ['tenant-unique'],
    reason: 'One active tenant per session: the key is the session, whichever tenant it is in',
  },
];

/** Of every row: what is looked up here is what says who the person is. */
const PRE_LOGIN_ROWS: ReplacementPolicy = {
  name: 'pre_login',
  roles: ['app_auth'],
  command: 'ALL',
  permissive: true,
  using: 'true',
  check: 'true',
};
const libraryTable = (name: string, app_auth: readonly string[]): LibraryTable => ({
  name,
  privileges: { app_runtime: [], app_auth, app_queue: [] },
  policies: app_auth.length > 0 ? [PRE_LOGIN_ROWS] : [],
});

/** The tables of the authentication library: credentials and sessions (ADR-0026). */
const AUTH_LIBRARY: LibrarySchemaEntry = {
  kind: 'library-schema',
  schema: 'auth',
  reason:
    'Password hashes and sessions, kept by the authentication library: the pre-login role alone ' +
    'reaches them, with what the adapter of packages/identity does and no more. No business data',
  tables: [
    libraryTable('user', ['SELECT', 'INSERT', 'DELETE']),
    libraryTable('account', ['SELECT', 'INSERT']),
    libraryTable('session', ['SELECT', 'INSERT', 'UPDATE("updatedAt")', 'DELETE']),
    // The library expects the table; nothing that is switched on uses it.
    libraryTable('verification', []),
  ],
  sequences: { app_runtime: [], app_auth: [], app_queue: [] },
};

/**
 * A tenant table with the tenant policy, listed for its privileges: the gate judges those exactly
 * only where an entry says them.
 */
const ORG_NODE: AllowlistEntry = {
  object: 'app.org_node',
  exempts: ['policy-exact'],
  reason:
    'The tenant policy and no other. app_runtime adds nodes and renames, moves or archives them; ' +
    'it never deletes one and cannot change its type, tenant or id. app_auth has nothing here',
  replacement: [tenantPolicy('tenant_id')],
  privileges: {
    app_runtime: [
      'SELECT',
      'INSERT',
      'UPDATE(name,status,parent_id,parent_type,version,updated_at)',
    ],
    app_auth: [],
    app_queue: [],
  },
};

/** Everything on one table of the queue, to one role. */
const queuePolicy = (
  name: string,
  role: string,
  command: ReplacementPolicy['command'] = 'ALL',
): ReplacementPolicy => ({
  ...{ name, roles: [role], command, permissive: true, using: 'true' },
  check: command === 'SELECT' ? null : 'true',
});
/** A job is taken only for the tenant and the actor that the transaction was opened for. */
const PUBLISH_OWN: ReplacementPolicy = {
  ...{ name: 'publish_own', roles: ['app_runtime'], command: 'INSERT', permissive: true },
  using: null,
  check: `(((data ->> 'tenantId'::text) = ( SELECT NULLIF(current_setting('app.tenant_id'::text, true), ''::text) AS "nullif")) AND (
CASE (data #>> '{actor,type}'::text[])
    WHEN 'human'::text THEN (data #>> '{actor,membershipId}'::text[])
    WHEN 'agent'::text THEN (data #>> '{actor,serviceIdentityId}'::text[])
    WHEN 'system'::text THEN ('system:'::text || (data #>> '{actor,name}'::text[]))
    ELSE NULL::text
END = ( SELECT NULLIF(current_setting('app.actor_id'::text, true), ''::text) AS "nullif")))`,
};
/**
 * And only with the settings of a queue that has subscribed to the event, and no longer as text than a
 * worker can read: every other job could stop the queue for all tenants.
 */
const PUBLISH_AS_QUEUE: ReplacementPolicy = {
  ...{ name: 'publish_as_queue', roles: ['app_runtime'], command: 'INSERT', permissive: false },
  using: null,
  check: `((octet_length((data)::text) <= 16384) AND (EXISTS ( SELECT
   FROM (pgboss.queue q
     JOIN pgboss.subscription s ON ((s.name = q.name)))
  WHERE ((q.name = job_common.name) AND (s.event = (job_common.data ->> 'type'::text)) AND (NOT (q.policy IS DISTINCT FROM job_common.policy)) AND (NOT (q.retry_limit IS DISTINCT FROM job_common.retry_limit)) AND (NOT (q.retry_delay IS DISTINCT FROM job_common.retry_delay)) AND (NOT (q.retry_backoff IS DISTINCT FROM job_common.retry_backoff)) AND (NOT (q.retry_delay_max IS DISTINCT FROM job_common.retry_delay_max)) AND (NOT (q.expire_seconds IS DISTINCT FROM job_common.expire_seconds)) AND (NOT (q.deletion_seconds IS DISTINCT FROM job_common.deletion_seconds)) AND (NOT (q.dead_letter IS DISTINCT FROM job_common.dead_letter)) AND (NOT (q.heartbeat_seconds IS DISTINCT FROM job_common.heartbeat_seconds)) AND (job_common.keep_until = (now() + ((q.retention_seconds)::double precision * '00:00:01'::interval)))))))`,
};
const queueTable = (
  name: string,
  app_queue: readonly string[] = [],
  app_runtime: readonly string[] = [],
  policies: readonly ReplacementPolicy[] = [],
): LibraryTable => ({
  name,
  privileges: { app_runtime, app_auth: [], app_queue },
  policies: [
    // Without it the forced row-level security would hide the rows from a migration of the library.
    queuePolicy('migrations', 'app_owner'),
    ...(app_queue.length > 0 ? [queuePolicy('queue_worker', 'app_queue')] : []),
    ...policies,
  ],
});
const READ_SETTINGS = queuePolicy('read_settings', 'app_runtime', 'SELECT');

/** The tables of the job library, with the jobs of every tenant (packages/events/README.md). */
const QUEUE_LIBRARY: LibrarySchemaEntry = {
  kind: 'library-schema',
  schema: 'pgboss',
  reason:
    'Jobs of all tenants, kept by the job library. app_runtime adds a job for the tenant and actor ' +
    'of its transaction, with the settings of its queue and at most 16 KiB long as text, and reads ' +
    'none. app_queue runs the library ' +
    'and reaches nothing else; but whoever holds its credential reads the ids in every job, can add ' +
    'one for any tenant whose id is in a job, and can delete them all: the worker refuses only ' +
    'claims that are untrue. The credential is guarded like that of app_runtime. Payloads carry ids',
  tables: [
    queueTable('version', ['SELECT', 'UPDATE(flow_on)']),
    queueTable(
      'queue',
      [
        'SELECT',
        'UPDATE(monitor_claim_on,monitor_on,maintain_on,deferred_count,blocked_count,queued_count,' +
          'ready_count,active_count,failed_count,total_count,retained_count,retained_on,' +
          'singletons_active,ready_history)',
      ],
      [
        'SELECT(name,policy,retry_limit,retry_delay,retry_backoff,retry_delay_max,expire_seconds,' +
          'retention_seconds,deletion_seconds,dead_letter,heartbeat_seconds)',
      ],
      [READ_SETTINGS],
    ),
    queueTable('subscription', ['SELECT'], ['SELECT(event,name)'], [READ_SETTINGS]),
    queueTable('job', ['INSERT']),
    queueTable(
      'job_common',
      ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      [
        'INSERT(id,name,data,policy,retry_limit,retry_delay,retry_backoff,retry_delay_max,' +
          'expire_seconds,deletion_seconds,keep_until,dead_letter,heartbeat_seconds)',
      ],
      [PUBLISH_OWN, PUBLISH_AS_QUEUE],
    ),
    queueTable('job_dependency', ['SELECT', 'DELETE']),
    queueTable('instance', ['SELECT', 'UPDATE(stopped_on)', 'DELETE']),
    // The features that use these are off.
    ...['schedule', 'bam', 'warning', 'queue_stats'].map((name) => queueTable(name)),
  ],
  sequences: { app_runtime: [], app_auth: [], app_queue: [] },
};
const QUEUE_CLOCK: AllowlistEntry = {
  object: 'pgboss.job_now()',
  exempts: ['executable-function'],
  reason: 'What time it is, in every statement of the job library: now() and nothing else',
  privileges: { app_runtime: [], app_auth: [], app_queue: ['EXECUTE'] },
  sha256: '3f827e651af737cc16b9094387f67010edb3eb7d4d7daf1b2a043d91e222d434',
};
/** A tenant table with the tenant policy, listed for its privileges like the one above. */
const PROCESSED_EVENT: AllowlistEntry = {
  object: 'app.processed_event',
  exempts: ['policy-exact'],
  reason:
    'The tenant policy and no other. Append-only: whoever could change or delete a row could have ' +
    'the effect of an event twice',
  replacement: [tenantPolicy('tenant_id')],
  privileges: { app_runtime: ['SELECT', 'INSERT'], app_auth: [], app_queue: [] },
};

/** The function of the append-only triggers (packages/audit/migrations). */
const REFUSE_AUDIT_CHANGE = '1d75295cdcf1994873ffead975cd8d8ca70d497840e2eb7ff09562a648ad2484';

/** The two triggers that make an audit table append-only, for every role. */
const appendOnly = (table: string): AllowlistEntry[] =>
  [
    [`${table}_append_only`, 'BEFORE DELETE OR UPDATE', 'ROW'],
    [`${table}_no_truncate`, 'BEFORE TRUNCATE', 'STATEMENT'],
  ].map(([name = '', events = '', level = '']) => ({
    object: `app.${table}.${name}`,
    exempts: ['table-trigger'],
    reason: 'Append-only: it raises on every change or removal of an audit record',
    trigger: {
      definition:
        `CREATE TRIGGER ${name} ${events} ON app.${table} FOR EACH ${level} ` +
        'EXECUTE FUNCTION app.refuse_audit_change()',
      sha256: REFUSE_AUDIT_CHANGE,
    },
  }));

const AUDIT: readonly AllowlistEntry[] = [
  {
    object: 'app.audit_event',
    exempts: ['policy-exact'],
    reason:
      "The tenant policy, the adding of the operator's events, and their name kept from the " +
      'application. app_runtime adds events and reads them; it changes and removes none, and says ' +
      'neither when one happened nor who acted. app_auth has nothing here',
    replacement: [
      tenantPolicy('tenant_id'),
      operatorPolicy(
        'operator_record',
        'INSERT',
        `((tenant_id = ${setting('app.tenant_id')}) AND (actor_type = 'system'::text) AND ` +
          `(actor_id = 'system:operator'::text))`,
      ),
      {
        name: 'operator_name_reserved',
        roles: ['app_runtime'],
        command: 'INSERT',
        permissive: false,
        using: null,
        check: `(actor_id IS DISTINCT FROM 'system:operator'::text)`,
      },
    ],
    privileges: {
      app_runtime: [
        'SELECT',
        'INSERT(tenant_id,id,actor_type,on_behalf_of,action_key,action_version,' +
          'resource_type,resource_id,outcome,reason,field_changes,content_refs,request_id,' +
          'idempotency_key)',
      ],
      app_auth: [],
      app_queue: [],
    },
  },
  {
    object: 'app.platform_audit_event',
    exempts: ['tenant-column', 'policy-exact', 'tenant-index', 'tenant-primary-key', 'auth-grants'],
    reason:
      'Global: events that belong to no tenant. app_auth adds them and reads none; app_runtime ' +
      'has nothing here',
    replacement: [
      {
        name: 'append',
        roles: ['app_auth'],
        command: 'INSERT',
        permissive: true,
        using: null,
        check: 'true',
      },
    ],
    privileges: {
      app_runtime: [],
      app_auth: ['INSERT(id,event_key,user_id,outcome,reason_code,request_id,client_ip_prefix)'],
      app_queue: [],
    },
  },
  {
    object: 'app.platform_audit_event.platform_audit_event_pkey',
    exempts: ['tenant-unique'],
    reason: 'Global table: the key of an event, which app_auth cannot read back',
  },
  ...appendOnly('audit_event'),
  ...appendOnly('platform_audit_event'),
];

/** A list that is the same for every tenant: read by the application, written at deploy. */
const lookup = (table: string, columns: string, reason: string): AllowlistEntry => ({
  object: `app.${table}`,
  lookup: true,
  exempts: ['tenant-column', 'policy-exact', 'tenant-index', 'tenant-primary-key'],
  reason,
  replacement: [
    {
      name: 'owner_all',
      roles: ['app_owner'],
      command: 'ALL',
      permissive: true,
      using: 'true',
      check: 'true',
    },
    {
      name: 'read_all',
      roles: ['app_runtime'],
      command: 'SELECT',
      permissive: true,
      using: 'true',
      check: null,
    },
  ],
  privileges: { app_runtime: [`SELECT(${columns})`], app_auth: [], app_queue: [] },
});

/** packages/platform and packages/authz: the modules and permissions that exist. No tenant data. */
const CATALOGUE: readonly AllowlistEntry[] = [
  lookup(
    'module',
    'key,kind,removed_at',
    'Global: which modules exist and which are core. The catalogue synchronisation writes it, as ' +
      'app_owner; no tenant does',
  ),
  lookup(
    'permission',
    'key,module_key,resource,action,effect,scopes,description,removed_at',
    'Global: which permissions exist, the same for every tenant; written at deploy as app_owner',
  ),
  ...[
    ['module.module_pkey', 'Global table: the key of a module'],
    ['module.module_key_kind_key', 'Global table: what the keys of the tenant tables refer to'],
    ['permission.permission_pkey', 'Global table: the key of a permission'],
  ].map(([key = '', reason = '']): AllowlistEntry => ({
    object: `app.${key}`,
    exempts: ['tenant-unique'],
    reason,
  })),
];

const OPERATOR =
  `((tenant_id = ${setting('app.tenant_id')}) AND (( SELECT ` +
  `current_setting('app.actor_id'::text, true) AS current_setting) = 'system:operator'::text))`;

/** A tenant table listed for its policies and privileges: no row is ever removed. */
const licence = (
  table: string,
  runtime: readonly string[],
  operator: readonly ReplacementPolicy[],
  reason: string,
): AllowlistEntry => ({
  object: `app.${table}`,
  exempts: ['policy-exact'],
  reason,
  replacement: [tenantPolicy('tenant_id'), ...operator],
  privileges: { app_runtime: runtime, app_auth: [], app_queue: [] },
});
const LICENCES: readonly AllowlistEntry[] = [
  licence(
    'entitlement',
    ['SELECT'],
    [
      operatorPolicy('operator_read', 'SELECT', OPERATOR),
      operatorPolicy('operator_add', 'INSERT', OPERATOR),
      operatorPolicy('operator_change', 'UPDATE', OPERATOR),
    ],
    'The application reads it and cannot license itself; the operator writes it, one tenant at a time',
  ),
  licence(
    'module_state',
    ['SELECT', 'INSERT', 'UPDATE(state,version,enabled_at,updated_at)'],
    [],
    'The tenant policy and no other. A module is switched on and off; the row stays what it is',
  ),
];

/** A tenant table of packages/authz with the tenant policy, listed for its privileges. */
const authzTable = (
  table: string,
  app_runtime: readonly string[],
  reason: string,
): AllowlistEntry => ({
  object: `app.${table}`,
  exempts: ['policy-exact'],
  reason: `The tenant policy and no other. ${reason}`,
  replacement: [tenantPolicy('tenant_id')],
  privileges: { app_runtime, app_auth: [], app_queue: [] },
});
/** The owner rule of packages/authz/migrations: one function behind both of its triggers. */
const KEEP_OWNER = '8d36e5ba3c290af6124ceb75905673f5c20b1f9f02b5245a58581c185ca7657f';
/** A trigger of the owner rule: not run for app_auth, which writes neither table. */
const ownerTrigger = (
  table: string,
  name: string,
  event: string,
  when: string,
  reason: string,
): AllowlistEntry => ({
  object: `app.${table}.${name}`,
  exempts: ['table-trigger'],
  reason,
  trigger: {
    definition:
      `CREATE TRIGGER ${name} AFTER ${event} ON app.${table} FOR EACH ROW ` +
      `WHEN (((CURRENT_USER <> 'app_auth'::name) AND ${when})) ` +
      'EXECUTE FUNCTION app.keep_tenant_owner()',
    sha256: KEEP_OWNER,
  },
});
const ROLES: readonly AllowlistEntry[] = [
  authzTable(
    'role',
    ['SELECT', 'INSERT', 'UPDATE(name,description,status,version,updated_at)'],
    'A role is archived, never removed, and stays a preset of the same key or none',
  ),
  authzTable(
    'role_grant',
    ['SELECT', 'INSERT', 'DELETE'],
    'A grant is added or removed, never edited',
  ),
  authzTable(
    'role_assignment',
    ['SELECT', 'INSERT(tenant_id,id,membership_id,role_id,org_node_id)', 'DELETE'],
    "An assignment is made and removed; who made it and when is the database's to say",
  ),
  {
    object: 'app.role_grant.role_grant_permission',
    exempts: ['table-trigger'],
    reason: 'Refuses a grant of a removed permission or of a scope that it does not declare',
    trigger: {
      definition:
        'CREATE TRIGGER role_grant_permission BEFORE INSERT OR UPDATE ON app.role_grant ' +
        "FOR EACH ROW WHEN ((CURRENT_USER <> 'app_auth'::name)) " +
        'EXECUTE FUNCTION app.check_role_grant()',
      sha256: '463276f80fd2eb2262a5a46a8b18011d48e5a5c753dee706910f5e4a68f484a2',
    },
  },
  ownerTrigger(
    'role_assignment',
    'role_assignment_keeps_owner',
    'DELETE',
    '(old.org_node_id IS NULL)',
    'Refuses to take the last owner of a tenant away by removing an assignment',
  ),
  ownerTrigger(
    'membership',
    'membership_keeps_owner',
    'UPDATE OF status, type',
    "(old.status = 'active'::text) AND (old.type = 'internal'::text) AND " +
      "((new.status <> 'active'::text) OR (new.type <> 'internal'::text))",
    'Refuses to take the last owner of a tenant away by deactivating their membership',
  ),
];

export const ALLOWLIST: readonly AllowlistItem[] = [
  TENANT_OPENER,
  USER_OPENER,
  TENANT_LOCK,
  ...PRE_LOGIN,
  ...ACTIVE_TENANT,
  AUTH_LIBRARY,
  QUEUE_LIBRARY,
  QUEUE_CLOCK,
  ORG_NODE,
  PROCESSED_EVENT,
  ...CATALOGUE,
  ...LICENCES,
  ...ROLES,
  ...AUDIT,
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
  { object: USER_OPENER.object, test: 'packages/db/test/auth-db.db.test.ts' },
  {
    object: 'app.try_lock_tenant_topic(text)',
    test: 'packages/organization/test/tenant-lock.db.test.ts',
  },
];
