/** Proof that the connected role cannot get around row-level security. */

const APP_SCHEMA = 'app';
const OWNER = 'app_owner';
/** Password hashes and sessions, for app_auth alone (ADR-0026). It need not exist. */
const AUTH_SCHEMA = 'auth';

/** Opens a tenant transaction, for app_runtime (infra/compose/initdb/per-database/database.sql). */
export const TENANT_OPENER = 'app.open_tenant_transaction(uuid, text)';
/** Opens a transaction for one person before there is a tenant, for app_auth. */
export const USER_OPENER = 'app.open_user_transaction(uuid)';

/**
 * The one lock app_runtime may take (packages/organization/migrations). It need not exist: a
 * database gets it with its migrations.
 */
export const TENANT_LOCK = 'app.try_lock_tenant_topic(text)';

/** The tables of the job library: jobs of every tenant (packages/events). It need not exist. */
const QUEUE_SCHEMA = 'pgboss';
/** What time it is, for the library: app_queue executes this and nothing else. */
export const QUEUE_CLOCK = 'pgboss.job_now()';
const JOBS = 'job_common';
const columns = (privilege: string, table: string, names: string): string[] =>
  names.split(' ').map((name) => `${privilege} ${table}.${name}`);

/**
 * What a role may do at most: in the queue, `PRIVILEGE table` or `PRIVILEGE table.column`, and of
 * the functions beside its own.
 */
interface RoleReach {
  readonly privileges: readonly string[];
  /** Its policies there that are just `true`, on purpose, as a violation prints them. */
  readonly openPolicies: readonly string[];
  /** Policies that have to be there, and say more than `true`, where it can add a job. */
  readonly neededPolicies: readonly string[];
  /** Of `RESTRICTED_BUILTINS`, those it may execute. */
  readonly builtins: readonly string[];
  /** Functions it may execute beside those it has to; each may be missing. */
  readonly optional: readonly string[];
}
const NO_REACH: RoleReach = {
  privileges: [],
  openPolicies: [],
  neededPolicies: [],
  builtins: [],
  optional: [],
};
/** app_runtime: it adds a job, and reads which queues want one and with what settings. */
const PUBLISHES: RoleReach = {
  builtins: [],
  optional: [TENANT_LOCK],
  privileges: [
    ...columns('SELECT', 'subscription', 'event name'),
    ...columns(
      'SELECT',
      'queue',
      'name policy retry_limit retry_delay retry_backoff retry_delay_max expire_seconds ' +
        'retention_seconds deletion_seconds dead_letter heartbeat_seconds',
    ),
    ...columns(
      'INSERT',
      JOBS,
      'id name data policy retry_limit retry_delay retry_backoff retry_delay_max expire_seconds ' +
        'deletion_seconds keep_until dead_letter heartbeat_seconds',
    ),
  ],
  openPolicies: [
    ...['queue', 'subscription'].map(
      (table) => `read_settings on ${QUEUE_SCHEMA}.${table} for SELECT`,
    ),
    // The permission catalogue and the list of modules: the same for every tenant, read only.
    `read_all on ${APP_SCHEMA}.module for SELECT`,
    `read_all on ${APP_SCHEMA}.permission for SELECT`,
  ],
  // The boundary between tenants in the queue, and what keeps one job from stopping all others.
  neededPolicies: [
    `publish_own on ${QUEUE_SCHEMA}.${JOBS} for INSERT`,
    `restrictive publish_as_queue on ${QUEUE_SCHEMA}.${JOBS} for INSERT`,
  ],
};
/** app_queue: what the library does. */
const RUNS_QUEUE: RoleReach = {
  // The library's own locks, for the length of a transaction.
  builtins: ['pg_advisory_xact_lock(bigint)', 'pg_try_advisory_xact_lock(bigint)'],
  optional: [],
  privileges: [
    ...['SELECT version', 'UPDATE version.flow_on', 'SELECT subscription', 'SELECT queue'],
    ...columns(
      'UPDATE',
      'queue',
      'monitor_claim_on monitor_on maintain_on deferred_count blocked_count queued_count ' +
        'ready_count active_count failed_count total_count retained_count retained_on ' +
        'singletons_active ready_history',
    ),
    'INSERT job',
    ...['SELECT', 'INSERT', 'UPDATE', 'DELETE'].map((privilege) => `${privilege} ${JOBS}`),
    ...['SELECT job_dependency', 'DELETE job_dependency'],
    ...['SELECT instance', 'UPDATE instance.stopped_on', 'DELETE instance'],
  ],
  openPolicies: [
    ...['version', 'queue', 'subscription', 'job', JOBS, 'job_dependency', 'instance'],
  ].map((table) => `queue_worker on ${QUEUE_SCHEMA}.${table} for ALL`),
  neededPolicies: [],
};

/** What a role has to do with the other schemas, told by the function that is its alone. */
function reachOf(functions: readonly string[]): { closed: string[]; may: RoleReach } {
  if (functions.includes(QUEUE_CLOCK)) {
    return { closed: [APP_SCHEMA, AUTH_SCHEMA], may: RUNS_QUEUE };
  }
  if (functions.includes(USER_OPENER)) return { closed: [QUEUE_SCHEMA], may: NO_REACH };
  return { closed: [AUTH_SCHEMA], may: PUBLISHES };
}

/**
 * Built-ins that run a query given as text. PostgreSQL lets everyone execute them; the bootstrap
 * of our databases does not.
 */
export const SQL_TEXT_FUNCTIONS: readonly string[] = [
  'query_to_xml(text, boolean, boolean, text)',
  'query_to_xmlschema(text, boolean, boolean, text)',
  'query_to_xml_and_xmlschema(text, boolean, boolean, text)',
  'ts_stat(text)',
  'ts_stat(text, text)',
  'ts_rewrite(tsquery, text)',
];

const bothKinds = (name: string): string[] => [`${name}(bigint)`, `${name}(integer, integer)`];

/**
 * Built-ins that act on other sessions or leave something behind that no rollback takes back:
 * advisory locks, cancelling and ending sessions, notifications and messages in the write-ahead
 * log. The bootstrap takes them from everyone; `app_queue` gets two of them back.
 */
export const RESTRICTED_BUILTINS: readonly string[] = [
  ...[
    'pg_advisory_lock',
    'pg_advisory_lock_shared',
    'pg_try_advisory_lock',
    'pg_try_advisory_lock_shared',
    'pg_advisory_xact_lock',
    'pg_advisory_xact_lock_shared',
    'pg_try_advisory_xact_lock',
    'pg_try_advisory_xact_lock_shared',
  ].flatMap(bothKinds),
  'pg_cancel_backend(integer)',
  'pg_terminate_backend(integer, bigint)',
  'pg_notify(text, text)',
  'pg_logical_emit_message(boolean, text, text, boolean)',
  'pg_logical_emit_message(boolean, text, bytea, boolean)',
];
/** By name, so that a form that a later version adds is judged too. */
const RESTRICTED_NAMES = [...new Set(RESTRICTED_BUILTINS.map((name) => name.split('(')[0]))];

/**
 * The policies of `app_auth` that are open on purpose, as a violation prints them: sign-in looks a
 * person up, or adds one, before anybody is named (ADR-0025), and writes a platform audit event,
 * which belongs to no tenant and which it cannot read back. Those of `app_runtime` are with its reach.
 */
export const PRE_LOGIN_OPEN_POLICIES: readonly string[] = [
  'look_up on app.app_user for SELECT',
  'sign_up on app.app_user for INSERT',
  'append on app.platform_audit_event for INSERT',
];

/** The part of a `pg` client this check needs. */
export interface RoleCheckClient {
  query(text: string, values: unknown[]): Promise<{ rows: unknown[] }>;
}

export type RoleViolationProperty =
  | 'superuser'
  | 'bypassrls'
  | 'createrole'
  | 'createdb'
  | 'replication'
  | 'owns-schema'
  | 'owns-relation'
  | 'owns-function'
  | 'owns-database'
  | 'owns-object'
  | 'truncate-privilege'
  | 'trigger-privilege'
  | 'references-privilege'
  | 'maintain-privilege'
  | 'create-in-app'
  | 'create-in-public'
  | 'create-in-pgboss'
  | 'create-in-database'
  | 'temporary-in-database'
  | 'parameter-privilege'
  | 'server-file-function'
  | 'authid-read'
  | 'role-setting'
  | 'set-config-function'
  | 'sql-text-function'
  | 'restricted-function'
  | 'settings-update'
  | 'missing-function'
  | 'application-function'
  | 'function-grant-option'
  | 'shared-function'
  | 'shared-set-config'
  | 'schema-owner'
  | 'rls-disabled'
  | 'rls-not-forced'
  | 'open-policy'
  | 'missing-policy'
  | 'auth-schema-privilege'
  | 'app-schema-privilege'
  | 'pgboss-schema-privilege'
  | 'queue-privilege'
  | 'predefined-role'
  | 'assumed-role'
  | 'schema-missing';

export interface RoleViolation {
  property: RoleViolationProperty;
  /**
   * The role that has the property: the current role or one it is a member of. For
   * `assumed-role`, the role that logged in.
   */
  role: string;
  /**
   * The name of the stored setting (never its value) or of the function, with ` to <role>` where
   * another role than `role` holds it; for `schema-owner`, the owner; the table for `rls-…`, and
   * `<policy> on <table> for <command>` for `open-policy` and `missing-policy`; the schema, table or sequence for
   * `…-schema-privilege`; `<privilege> on <table>` for `queue-privilege`, with the
   * columns behind the privilege where it is not on the whole table.
   */
  detail?: string;
}

export class RuntimeRoleError extends Error {
  override readonly name = 'RuntimeRoleError';
  readonly role: string;
  readonly violations: readonly RoleViolation[];

  constructor(role: string, violations: readonly RoleViolation[]) {
    const details = violations.map((v) => {
      const name = v.detail === undefined ? v.property : `${v.property} [${v.detail}]`;
      return v.role === role ? name : `${name} (via ${v.role})`;
    });
    super(`Role "${role}" is not safe as a runtime role: ${details.join(', ')}`);
    this.role = role;
    this.violations = violations;
  }
}

// The caller's search_path must not be able to redirect anything here, so every relation, function,
// type and operator names pg_catalog (keywords such as current_user cannot be redirected).
// Memberships are followed whatever their INHERIT or SET options: an admin option could widen them.
const QUERY = `
WITH RECURSIVE reachable(oid) AS (
  SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname OPERATOR(pg_catalog.=) current_user
  UNION
  SELECT m.roleid FROM pg_catalog.pg_auth_members m JOIN reachable x
    ON m.member OPERATOR(pg_catalog.=) x.oid
),
roles AS (
  SELECT r.* FROM pg_catalog.pg_roles r JOIN reachable x ON x.oid OPERATOR(pg_catalog.=) r.oid
),
me AS (
  SELECT r.oid, r.rolname FROM pg_catalog.pg_roles r
  WHERE r.rolname OPERATOR(pg_catalog.=) current_user
),
db AS (
  SELECT d.oid, d.datdba FROM pg_catalog.pg_database d
  WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
),
app_schema AS (
  SELECT n.oid, n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname OPERATOR(pg_catalog.=) $1
),
logins(name) AS (
  SELECT session_user::pg_catalog.text
  -- SET SESSION AUTHORIZATION changes session_user; the two below keep the original login.
  UNION SELECT a.usename::pg_catalog.text FROM pg_catalog.pg_stat_activity a
    WHERE a.pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid()
  -- With password authentication the identity is the role name; other methods may map it.
  UNION SELECT pg_catalog.substr(system_user,
    pg_catalog.strpos(system_user, ':') OPERATOR(pg_catalog.+) 1)
    WHERE pg_catalog.split_part(system_user, ':', 1) OPERATOR(pg_catalog.=)
      ANY (ARRAY['scram-sha-256', 'md5', 'password'])
),
violations(property, role) AS (
  SELECT 'superuser', rolname FROM roles WHERE rolsuper
  UNION ALL SELECT 'bypassrls', rolname FROM roles WHERE rolbypassrls
  UNION ALL SELECT 'createrole', rolname FROM roles WHERE rolcreaterole
  UNION ALL SELECT 'createdb', rolname FROM roles WHERE rolcreatedb
  UNION ALL SELECT 'replication', rolname FROM roles WHERE rolreplication
  UNION ALL
  SELECT 'owns-schema', rolname FROM roles
    WHERE EXISTS (SELECT FROM app_schema s WHERE s.nspowner OPERATOR(pg_catalog.=) roles.oid)
  UNION ALL
  SELECT 'owns-relation', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_class c JOIN app_schema s
                  ON c.relnamespace OPERATOR(pg_catalog.=) s.oid
                  WHERE c.relowner OPERATOR(pg_catalog.=) roles.oid)
  UNION ALL
  SELECT 'owns-function', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_proc p JOIN app_schema s
                  ON p.pronamespace OPERATOR(pg_catalog.=) s.oid
                  WHERE p.proowner OPERATOR(pg_catalog.=) roles.oid)
  UNION ALL
  SELECT 'owns-database', rolname FROM roles JOIN db ON db.datdba OPERATOR(pg_catalog.=) roles.oid
  -- Anything owned anywhere in the cluster, whatever its kind.
  UNION ALL
  SELECT 'owns-object', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_shdepend d
                  WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_authid'::pg_catalog.regclass
                    AND d.refobjid OPERATOR(pg_catalog.=) roles.oid
                    AND d.deptype OPERATOR(pg_catalog.=) 'o')
  -- Row-level security does not restrict TRUNCATE or foreign-key checks. Effective privileges,
  -- so PUBLIC and inherited grants count.
  UNION ALL
  SELECT DISTINCT pg_catalog.lower(p.name) OPERATOR(pg_catalog.||) '-privilege', roles.rolname
    FROM roles
    CROSS JOIN app_schema s
    JOIN pg_catalog.pg_class c
      ON c.relnamespace OPERATOR(pg_catalog.=) s.oid
     AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p', 'v', 'm', 'f']::pg_catalog."char"[])
    CROSS JOIN (VALUES ('TRUNCATE'), ('TRIGGER'), ('REFERENCES'), ('MAINTAIN')) AS p(name)
    WHERE CASE
            -- Also granted column by column.
            WHEN p.name OPERATOR(pg_catalog.=) 'REFERENCES'
              THEN pg_catalog.has_any_column_privilege(roles.oid, c.oid, p.name)
            ELSE pg_catalog.has_table_privilege(roles.oid, c.oid, p.name)
          END
  UNION ALL
  SELECT 'create-in-' OPERATOR(pg_catalog.||) n.nspname, roles.rolname
    FROM roles JOIN pg_catalog.pg_namespace n ON n.nspname OPERATOR(pg_catalog.=) ANY (ARRAY[$1, 'public', '${QUEUE_SCHEMA}'])
    WHERE pg_catalog.has_schema_privilege(roles.oid, n.oid, 'CREATE')
  UNION ALL
  SELECT 'create-in-database', rolname FROM roles JOIN db
    ON pg_catalog.has_database_privilege(roles.oid, db.oid, 'CREATE')
  -- Names of types and relations are looked for in pg_temp first, whatever search_path says:
  -- what a role can make there can stand in for what a function that runs as the owner means.
  UNION ALL
  SELECT 'temporary-in-database', rolname FROM roles JOIN db
    ON pg_catalog.has_database_privilege(roles.oid, db.oid, 'TEMPORARY')
  -- No parameter is granted by default, so any entry is a deliberate widening.
  UNION ALL
  SELECT DISTINCT 'parameter-privilege', roles.rolname
    FROM pg_catalog.pg_parameter_acl p
    CROSS JOIN LATERAL pg_catalog.aclexplode(p.paracl) a
    JOIN roles ON a.grantee OPERATOR(pg_catalog.=) roles.oid
  UNION ALL
  SELECT DISTINCT 'parameter-privilege', current_user
    FROM pg_catalog.pg_parameter_acl p
    CROSS JOIN LATERAL pg_catalog.aclexplode(p.paracl) a
    WHERE a.grantee OPERATOR(pg_catalog.=) 0
  UNION ALL
  SELECT DISTINCT 'server-file-function', roles.rolname
    FROM roles
    JOIN pg_catalog.pg_proc f
      ON f.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
     AND f.proname OPERATOR(pg_catalog.=) ANY (ARRAY['pg_read_file', 'pg_read_binary_file', 'pg_ls_dir',
                               'pg_stat_file', 'lo_import', 'lo_export'])
    WHERE pg_catalog.has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  UNION ALL
  SELECT 'authid-read', rolname FROM roles
    WHERE pg_catalog.has_any_column_privilege(roles.oid, 'pg_catalog.pg_authid'::pg_catalog.regclass, 'SELECT')
  -- Predefined roles carry powers (server programs and files, all data) that no attribute shows.
  UNION ALL SELECT 'predefined-role', rolname FROM roles WHERE pg_catalog.starts_with(rolname, 'pg_')
  -- After SET ROLE or SET SESSION AUTHORIZATION the session can go back to the login role.
  UNION ALL SELECT 'assumed-role', name FROM logins WHERE name OPERATOR(pg_catalog.<>) current_user
  -- Without the schema the ownership checks would pass by finding nothing.
  UNION ALL SELECT 'schema-missing', current_user WHERE NOT EXISTS (SELECT FROM app_schema)
),
-- Stored defaults that apply to this role or in this database: a planted one outlives the
-- session and is what a connection reset restores.
settings(property, role, detail) AS (
  SELECT DISTINCT 'role-setting', current_user::pg_catalog.text, pg_catalog.split_part(c.entry, '=', 1)
  FROM pg_catalog.pg_db_role_setting s
  CROSS JOIN me
  CROSS JOIN db
  CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS c(entry)
  WHERE (s.setrole OPERATOR(pg_catalog.=) 0 OR s.setrole OPERATOR(pg_catalog.=) me.oid)
    AND (s.setdatabase OPERATOR(pg_catalog.=) 0 OR s.setdatabase OPERATOR(pg_catalog.=) db.oid)
    AND NOT EXISTS (
      SELECT FROM pg_catalog.unnest($2::pg_catalog.text[]) AS allowed(entry)
      WHERE allowed.entry OPERATOR(pg_catalog.=) c.entry
    )
),
functions(oid, schema, owner, proname, acl, name) AS (
  SELECT p.oid, n.nspname, p.proowner, p.proname,
         -- Without an ACL the built-in default holds, which includes PUBLIC.
         coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner)), pg_catalog.format(
           '%s%s(%s)',
           CASE WHEN n.nspname OPERATOR(pg_catalog.=) 'pg_catalog' THEN ''
                ELSE pg_catalog.quote_ident(n.nspname) OPERATOR(pg_catalog.||) '.' END,
           pg_catalog.quote_ident(p.proname), pg_catalog.oidvectortypes(p.proargtypes))
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) p.pronamespace
  WHERE p.proname OPERATOR(pg_catalog.=) 'set_config'
     OR n.nspname OPERATOR(pg_catalog.<>) 'pg_catalog'
     OR p.proname OPERATOR(pg_catalog.=) ANY (ARRAY['query_to_xml', 'query_to_xmlschema',
          'query_to_xml_and_xmlschema', 'ts_stat', 'ts_rewrite'])
     OR p.proname OPERATOR(pg_catalog.=) ANY ($10::pg_catalog.text[])
),
grantees(oid, grantee) AS (
  SELECT f.oid, CASE WHEN a.grantee OPERATOR(pg_catalog.=) 0 THEN 'PUBLIC'
                     ELSE pg_catalog.pg_get_userbyid(a.grantee)::pg_catalog.text END
  FROM functions f CROSS JOIN LATERAL pg_catalog.aclexplode(f.acl) a
  WHERE a.grantee OPERATOR(pg_catalog.<>) f.owner
),
-- Whoever changes a setting from a SELECT changes the tenant. By effective privilege, because a
-- database that did not run our bootstrap still has PostgreSQL's grants to PUBLIC.
calls(property, role, detail) AS (
  SELECT 'set-config-function', roles.rolname, NULL
  FROM roles CROSS JOIN functions f
  WHERE f.schema OPERATOR(pg_catalog.=) 'pg_catalog'
    AND f.name OPERATOR(pg_catalog.=) 'set_config(text, text, boolean)'
    AND pg_catalog.has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  UNION ALL
  SELECT 'sql-text-function', roles.rolname, f.name
  FROM roles CROSS JOIN functions f
  WHERE f.schema OPERATOR(pg_catalog.=) 'pg_catalog'
    AND f.name OPERATOR(pg_catalog.=) ANY ($4::pg_catalog.text[])
    AND pg_catalog.has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  -- $11: those of the closed list that this role has to have.
  UNION ALL
  SELECT 'restricted-function', roles.rolname, f.name
  FROM roles CROSS JOIN functions f
  WHERE f.schema OPERATOR(pg_catalog.=) 'pg_catalog'
    AND f.proname OPERATOR(pg_catalog.=) ANY ($10::pg_catalog.text[])
    AND f.name OPERATOR(pg_catalog.<>) ALL ($11::pg_catalog.text[])
    AND pg_catalog.has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  UNION ALL
  SELECT 'settings-update', rolname, NULL FROM roles
  WHERE pg_catalog.has_any_column_privilege(
    roles.oid, 'pg_catalog.pg_settings'::pg_catalog.regclass, 'UPDATE')
  -- Any other function could do for the caller what the caller may not.
  UNION ALL
  SELECT 'application-function', roles.rolname, f.name
  FROM roles CROSS JOIN functions f
  WHERE f.schema OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_catalog', 'information_schema'])
    AND f.name OPERATOR(pg_catalog.<>) ALL ($3::pg_catalog.text[] OPERATOR(pg_catalog.||) $12::pg_catalog.text[])
    AND pg_catalog.has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  UNION ALL
  SELECT 'missing-function', me.rolname, wanted.name
  FROM me CROSS JOIN pg_catalog.unnest($3::pg_catalog.text[]) AS wanted(name)
  WHERE NOT EXISTS (
    SELECT FROM functions f WHERE f.name OPERATOR(pg_catalog.=) wanted.name
      AND pg_catalog.has_function_privilege(me.oid, f.oid, 'EXECUTE'))
  -- What other roles hold matters too: they are kept from a tenant only by not having it.
  UNION ALL
  SELECT 'function-grant-option', me.rolname, f.name
  FROM me CROSS JOIN functions f
  WHERE f.name OPERATOR(pg_catalog.=) ANY ($3::pg_catalog.text[] OPERATOR(pg_catalog.||) $12::pg_catalog.text[])
    AND pg_catalog.has_function_privilege(me.oid, f.oid, 'EXECUTE WITH GRANT OPTION')
  UNION ALL
  SELECT DISTINCT 'shared-function', me.rolname,
         f.name OPERATOR(pg_catalog.||) ' to ' OPERATOR(pg_catalog.||) g.grantee
  FROM me CROSS JOIN functions f JOIN grantees g ON g.oid OPERATOR(pg_catalog.=) f.oid
  WHERE f.name OPERATOR(pg_catalog.=) ANY ($3::pg_catalog.text[] OPERATOR(pg_catalog.||) $12::pg_catalog.text[])
    AND g.grantee OPERATOR(pg_catalog.<>) me.rolname
  UNION ALL
  SELECT DISTINCT 'shared-set-config', me.rolname,
         f.name OPERATOR(pg_catalog.||) ' to ' OPERATOR(pg_catalog.||) g.grantee
  FROM me CROSS JOIN functions f JOIN grantees g ON g.oid OPERATOR(pg_catalog.=) f.oid
  WHERE f.schema OPERATOR(pg_catalog.=) 'pg_catalog'
    AND f.name OPERATOR(pg_catalog.=) 'set_config(text, text, boolean)'
    AND g.grantee OPERATOR(pg_catalog.<>) ALL (ARRAY[me.rolname::pg_catalog.text, $5])
  UNION ALL
  SELECT 'schema-owner', me.rolname, pg_catalog.pg_get_userbyid(s.nspowner)
  FROM me CROSS JOIN app_schema s
  WHERE pg_catalog.pg_get_userbyid(s.nspowner) OPERATOR(pg_catalog.<>) $5
),
-- The smallest look at the tables themselves: what the role can touch must have its policies in
-- force, and none that lets every row through. Whether they are the reviewed ones is the leak gate's.
tables AS (
  SELECT DISTINCT c.oid, c.relrowsecurity, c.relforcerowsecurity, pg_catalog.format(
           '%I.%I', n.nspname, c.relname) AS name
  FROM roles
  JOIN pg_catalog.pg_namespace n ON n.nspname OPERATOR(pg_catalog.=) ANY (ARRAY[$1, '${QUEUE_SCHEMA}'])
  JOIN pg_catalog.pg_class c
    ON c.relnamespace OPERATOR(pg_catalog.=) n.oid
   AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p']::pg_catalog."char"[])
  WHERE pg_catalog.has_table_privilege(roles.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
     OR pg_catalog.has_any_column_privilege(roles.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
),
policies(name, permissive, open) AS (
  SELECT pg_catalog.format('%s%I on %s for %s', CASE WHEN NOT p.polpermissive THEN 'restrictive ' END,
           p.polname, t.name,
           CASE p.polcmd WHEN '*' THEN 'ALL' WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                         WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' END),
    p.polpermissive,
    -- Told the table, pg_get_expr() locks it: one migration's exclusive lock would hold up every
    -- check. Without a table it locks nothing, and raises an error where there is a column. With a
    -- column or a subquery an expression is never just "true", so only the others are read. Should
    -- a later version write its trees in another way, that error fails the check.
    EXISTS (
      SELECT FROM (VALUES (p.polqual), (p.polwithcheck)) AS e(expr)
      WHERE CASE WHEN e.expr::pg_catalog.text OPERATOR(pg_catalog.~) '[{](VAR|SUBLINK) ' THEN false
                 ELSE pg_catalog.pg_get_expr(e.expr, 0) OPERATOR(pg_catalog.=) 'true' END)
  FROM tables t JOIN pg_catalog.pg_policy p ON p.polrelid OPERATOR(pg_catalog.=) t.oid
  WHERE 0::pg_catalog.oid OPERATOR(pg_catalog.=) ANY (p.polroles)
     OR EXISTS (SELECT FROM roles WHERE roles.oid OPERATOR(pg_catalog.=) ANY (p.polroles))
),
drift(property, detail) AS (
  SELECT 'rls-disabled', name FROM tables WHERE NOT relrowsecurity
  UNION ALL
  SELECT 'rls-not-forced', name FROM tables WHERE relrowsecurity AND NOT relforcerowsecurity
  UNION ALL
  SELECT 'open-policy', name FROM policies
  WHERE permissive AND open AND name OPERATOR(pg_catalog.<>) ALL ($6::pg_catalog.text[])
  -- $9: a job is held to its tenant and its queue by these two alone.
  UNION ALL
  SELECT 'missing-policy', needed.name FROM pg_catalog.unnest($9::pg_catalog.text[]) AS needed(name)
  WHERE EXISTS (SELECT FROM tables WHERE name OPERATOR(pg_catalog.=) '${QUEUE_SCHEMA}.${JOBS}')
    AND NOT EXISTS (SELECT FROM policies
                    WHERE policies.name OPERATOR(pg_catalog.=) needed.name AND NOT policies.open)
),
-- $7: the schemas this role has no business in, not even to look at what is there. Functions are
-- judged above, wherever they are. Effective privileges, so PUBLIC and memberships count.
closed(property, role, detail) AS (
  SELECT n.nspname OPERATOR(pg_catalog.||) '-schema-privilege', roles.rolname,
         pg_catalog.quote_ident(n.nspname)
  FROM roles CROSS JOIN pg_catalog.pg_namespace n
  WHERE n.nspname OPERATOR(pg_catalog.=) ANY ($7::pg_catalog.text[])
    AND pg_catalog.has_schema_privilege(roles.oid, n.oid, 'USAGE, CREATE')
  UNION ALL
  SELECT n.nspname OPERATOR(pg_catalog.||) '-schema-privilege', roles.rolname,
         pg_catalog.format('%I.%I', n.nspname, c.relname)
  FROM roles CROSS JOIN pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
  WHERE n.nspname OPERATOR(pg_catalog.=) ANY ($7::pg_catalog.text[])
    AND CASE
          WHEN c.relkind OPERATOR(pg_catalog.=) 'S'
            THEN pg_catalog.has_sequence_privilege(roles.oid, c.oid, 'USAGE, SELECT, UPDATE')
          WHEN c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p', 'v', 'm', 'f']::pg_catalog."char"[])
            THEN pg_catalog.has_table_privilege(roles.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
              OR pg_catalog.has_any_column_privilege(roles.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          ELSE false
        END
),
-- $8: of the job queue this role has these privileges at most, each on the table or the column it
-- names. The queue holds what every tenant has to do: a mistaken grant there would show it to all
-- of them, or let one of them stop it.
queue_tables(oid, name, relname) AS (
  SELECT c.oid, pg_catalog.format('%I.%I', n.nspname, c.relname), c.relname
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
  WHERE n.nspname OPERATOR(pg_catalog.=) '${QUEUE_SCHEMA}'
    AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p', 'v', 'm', 'f']::pg_catalog."char"[])
),
queue(property, role, detail) AS (
  SELECT 'queue-privilege', roles.rolname, pg_catalog.format('%s on %s', p.name, t.name)
  FROM roles CROSS JOIN queue_tables t
  CROSS JOIN (VALUES ('DELETE'), ('TRUNCATE'), ('TRIGGER'), ('MAINTAIN')) AS p(name)
  WHERE pg_catalog.has_table_privilege(roles.oid, t.oid, p.name)
    AND pg_catalog.format('%s %s', p.name, t.relname) OPERATOR(pg_catalog.<>) ALL ($8::pg_catalog.text[])
  UNION ALL
  SELECT 'queue-privilege', roles.rolname, pg_catalog.format('%s%s on %s', p.name,
           CASE WHEN NOT pg_catalog.has_table_privilege(roles.oid, t.oid, p.name) THEN
             pg_catalog.format(' (%s)', pg_catalog.string_agg(
               pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)) END, t.name)
  FROM roles CROSS JOIN queue_tables t
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(name)
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid OPERATOR(pg_catalog.=) t.oid AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped
  WHERE pg_catalog.has_column_privilege(roles.oid, t.oid, a.attnum, p.name)
    AND pg_catalog.format('%s %s', p.name, t.relname) OPERATOR(pg_catalog.<>) ALL ($8::pg_catalog.text[])
    AND pg_catalog.format('%s %s.%s', p.name, t.relname, a.attname) OPERATOR(pg_catalog.<>)
      ALL ($8::pg_catalog.text[])
  GROUP BY roles.oid, roles.rolname, t.oid, t.name, p.name
),
failed(property, role, detail) AS (
  SELECT property, role::pg_catalog.text, NULL::pg_catalog.text FROM violations
  UNION ALL SELECT property, role, detail FROM settings
  UNION ALL SELECT property, role::pg_catalog.text, detail::pg_catalog.text FROM calls
  UNION ALL SELECT property, current_user::pg_catalog.text, detail FROM drift
  UNION ALL SELECT property, role::pg_catalog.text, detail FROM closed
  UNION ALL SELECT property, role::pg_catalog.text, detail FROM queue
)
SELECT current_user AS current_role, f.property, f.role, f.detail
FROM (SELECT) AS one LEFT JOIN failed f ON true
ORDER BY f.property, f.role, f.detail
`;

/** `allowedRoleSettings` is malformed or lists a setting that may never be allowed. */
export class AllowedRoleSettingsError extends Error {
  override readonly name = 'AllowedRoleSettingsError';
}

/**
 * Settings that decide which tenant or role a query runs as, what its names resolve to, or which
 * code is loaded into the session.
 */
const NEVER_ALLOWED = [
  'row_security',
  'role',
  'session_authorization',
  'search_path',
  'session_preload_libraries',
  'local_preload_libraries',
];
const SETTING = /^([A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)*)=/;

/** A copy of the option, or a throw. Messages carry names only, never values. */
function checkedSettings(option: unknown): string[] {
  if (!Array.isArray(option)) {
    throw new AllowedRoleSettingsError('allowedRoleSettings must be an array');
  }
  // `Array.from` turns holes into `undefined`; `every` and `map` would skip them.
  return Array.from(option as unknown[], (entry, index) => {
    const name = typeof entry === 'string' ? SETTING.exec(entry)?.[1]?.toLowerCase() : undefined;
    if (name === undefined) {
      throw new AllowedRoleSettingsError(
        `allowedRoleSettings[${String(index)}] must be a "name=value" string`,
      );
    }
    if (name.startsWith('app.') || NEVER_ALLOWED.includes(name)) {
      throw new AllowedRoleSettingsError(`Setting "${name}" may never be allowed`);
    }
    return entry as string;
  });
}

interface Row {
  current_role: string;
  property: RoleViolationProperty | null;
  role: string | null;
  detail: string | null;
}

/**
 * Throws `RuntimeRoleError`, naming every failed property, unless the current role is safe.
 * `allowedRoleSettings` lists the stored settings the deployment expects, each as the exact
 * `name=value` entry of `pg_db_role_setting`. `app.*`, `row_security`, `role`,
 * `session_authorization`, `search_path`, `session_preload_libraries` and
 * `local_preload_libraries` can never be listed (`AllowedRoleSettingsError`).
 *
 * `functions` lists every function outside `pg_catalog` that the role executes, as
 * `schema.name(types)`: each of them, without grant option, and no other; and no role but it and
 * the owner executes them. Without the list, what `app_runtime` holds: the tenant opener alone.
 * `app_auth` holds the user opener alone, and `app_queue` the clock of the job queue. So one role
 * never passes for another.
 *
 * On every table of the application and the queue that the role holds any privilege on, row-level
 * security is enabled and forced, and no permissive policy that applies to it is just `true`, except the
 * `openPolicies`, each as `policy on schema.table for COMMAND`, and those listed here for the queue.
 *
 * What the role holds in the other schemas follows from its function: `auth` is for `app_auth`
 * alone, `app` is not for `app_queue`, and of the job queue in `pgboss` `app_runtime` can add a job
 * and `app_queue` do what the library does, column by column. Whoever can add a job is held to its
 * own tenant and to the settings of the queue by two policies, which have to be there. These two
 * schemas need not exist.
 */
export async function assertRuntimeRole(
  client: RoleCheckClient,
  allowedRoleSettings: readonly string[] = [],
  functions: readonly string[] = [TENANT_OPENER],
  openPolicies: readonly string[] = [],
): Promise<void> {
  const allowed = checkedSettings(allowedRoleSettings);
  const reach = reachOf(functions);
  const { rows: result } = await client.query(QUERY, [
    APP_SCHEMA,
    allowed,
    [...functions],
    [...SQL_TEXT_FUNCTIONS],
    OWNER,
    [...openPolicies, ...reach.may.openPolicies],
    reach.closed,
    [...reach.may.privileges],
    [...reach.may.neededPolicies],
    RESTRICTED_NAMES,
    [...reach.may.builtins],
    [...reach.may.optional],
  ]);
  const rows = result as Row[];
  const [first] = rows;
  // No row at all means the catalog was not really queried: fail closed.
  if (!first) throw new Error('Runtime role check returned no result');
  const violations = rows.flatMap(({ property, role, detail }) => {
    if (property === null || role === null) return [];
    return [detail === null ? { property, role } : { property, role, detail }];
  });
  if (violations.length > 0) throw new RuntimeRoleError(first.current_role, violations);
}
