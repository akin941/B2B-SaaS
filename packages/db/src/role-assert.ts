/** Proof that the connected role cannot get around row-level security. */

const APP_SCHEMA = 'app';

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
  | 'create-in-database'
  | 'parameter-privilege'
  | 'server-file-function'
  | 'authid-read'
  | 'role-setting'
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
  /** The name of the stored setting, for `role-setting`. Never its value. */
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

// Memberships are followed whatever their INHERIT or SET options: an admin option could widen them.
const QUERY = `
WITH RECURSIVE reachable(oid) AS (
  SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
  UNION
  SELECT m.roleid FROM pg_catalog.pg_auth_members m JOIN reachable x ON m.member = x.oid
),
roles AS (
  SELECT r.* FROM pg_catalog.pg_roles r JOIN reachable x ON x.oid = r.oid
),
me AS (
  SELECT r.oid, r.rolname FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
),
db AS (
  SELECT d.oid, d.datdba FROM pg_catalog.pg_database d WHERE d.datname = current_database()
),
app_schema AS (
  SELECT n.oid, n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname = $1
),
logins(name) AS (
  SELECT session_user::text
  -- SET SESSION AUTHORIZATION changes session_user; the two below keep the original login.
  UNION SELECT a.usename::text FROM pg_catalog.pg_stat_activity a WHERE a.pid = pg_backend_pid()
  -- With password authentication the identity is the role name; other methods may map it.
  UNION SELECT substr(system_user, strpos(system_user, ':') + 1)
    WHERE split_part(system_user, ':', 1) IN ('scram-sha-256', 'md5', 'password')
),
violations(property, role) AS (
  SELECT 'superuser', rolname FROM roles WHERE rolsuper
  UNION ALL SELECT 'bypassrls', rolname FROM roles WHERE rolbypassrls
  UNION ALL SELECT 'createrole', rolname FROM roles WHERE rolcreaterole
  UNION ALL SELECT 'createdb', rolname FROM roles WHERE rolcreatedb
  UNION ALL SELECT 'replication', rolname FROM roles WHERE rolreplication
  UNION ALL
  SELECT 'owns-schema', rolname FROM roles
    WHERE EXISTS (SELECT FROM app_schema s WHERE s.nspowner = roles.oid)
  UNION ALL
  SELECT 'owns-relation', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_class c JOIN app_schema s ON c.relnamespace = s.oid
                  WHERE c.relowner = roles.oid)
  UNION ALL
  SELECT 'owns-function', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_proc p JOIN app_schema s ON p.pronamespace = s.oid
                  WHERE p.proowner = roles.oid)
  UNION ALL
  SELECT 'owns-database', rolname FROM roles JOIN db ON db.datdba = roles.oid
  -- Anything owned anywhere in the cluster, whatever its kind.
  UNION ALL
  SELECT 'owns-object', rolname FROM roles
    WHERE EXISTS (SELECT FROM pg_catalog.pg_shdepend d
                  WHERE d.refclassid = 'pg_catalog.pg_authid'::regclass
                    AND d.refobjid = roles.oid AND d.deptype = 'o')
  -- Row-level security does not restrict TRUNCATE or foreign-key checks. Effective privileges,
  -- so PUBLIC and inherited grants count.
  UNION ALL
  SELECT DISTINCT lower(p.name) || '-privilege', roles.rolname
    FROM roles
    CROSS JOIN app_schema s
    JOIN pg_catalog.pg_class c
      ON c.relnamespace = s.oid AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    CROSS JOIN (VALUES ('TRUNCATE'), ('TRIGGER'), ('REFERENCES'), ('MAINTAIN')) AS p(name)
    WHERE CASE p.name
            -- Also granted column by column.
            WHEN 'REFERENCES' THEN has_any_column_privilege(roles.oid, c.oid, p.name)
            ELSE has_table_privilege(roles.oid, c.oid, p.name)
          END
  UNION ALL
  SELECT 'create-in-' || n.nspname, roles.rolname
    FROM roles JOIN pg_catalog.pg_namespace n ON n.nspname IN ($1, 'public')
    WHERE has_schema_privilege(roles.oid, n.oid, 'CREATE')
  UNION ALL
  SELECT 'create-in-database', rolname FROM roles JOIN db
    ON has_database_privilege(roles.oid, db.oid, 'CREATE')
  -- No parameter is granted by default, so any entry is a deliberate widening.
  UNION ALL
  SELECT DISTINCT 'parameter-privilege', roles.rolname
    FROM pg_catalog.pg_parameter_acl p
    CROSS JOIN LATERAL aclexplode(p.paracl) a
    JOIN roles ON a.grantee = roles.oid
  UNION ALL
  SELECT DISTINCT 'parameter-privilege', current_user
    FROM pg_catalog.pg_parameter_acl p
    CROSS JOIN LATERAL aclexplode(p.paracl) a
    WHERE a.grantee = 0
  UNION ALL
  SELECT DISTINCT 'server-file-function', roles.rolname
    FROM roles
    JOIN pg_catalog.pg_proc f
      ON f.pronamespace = 'pg_catalog'::regnamespace
     AND f.proname IN ('pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'pg_stat_file',
                       'lo_import', 'lo_export')
    WHERE has_function_privilege(roles.oid, f.oid, 'EXECUTE')
  UNION ALL
  SELECT 'authid-read', rolname FROM roles
    WHERE has_any_column_privilege(roles.oid, 'pg_catalog.pg_authid'::regclass, 'SELECT')
  -- Predefined roles carry powers (server programs and files, all data) that no attribute shows.
  UNION ALL SELECT 'predefined-role', rolname FROM roles WHERE starts_with(rolname, 'pg_')
  -- After SET ROLE or SET SESSION AUTHORIZATION the session can go back to the login role.
  UNION ALL SELECT 'assumed-role', name FROM logins WHERE name <> current_user
  -- Without the schema the ownership checks would pass by finding nothing.
  UNION ALL SELECT 'schema-missing', current_user WHERE NOT EXISTS (SELECT FROM app_schema)
)
,
-- Stored defaults that apply to this role or in this database: a planted one outlives the
-- session and is what a connection reset restores.
settings(property, role, detail) AS (
  SELECT DISTINCT 'role-setting', current_user::text, split_part(c.entry, '=', 1)
  FROM pg_catalog.pg_db_role_setting s
  CROSS JOIN me
  CROSS JOIN db
  CROSS JOIN LATERAL unnest(s.setconfig) AS c(entry)
  WHERE (s.setrole = me.oid OR (s.setrole = 0 AND s.setdatabase = 0) OR s.setdatabase = db.oid)
    AND c.entry <> ALL ($2::text[])
),
failed(property, role, detail) AS (
  SELECT property, role::text, NULL::text FROM violations
  UNION ALL SELECT property, role, detail FROM settings
)
SELECT current_user AS current_role, f.property, f.role, f.detail
FROM (SELECT) AS one LEFT JOIN failed f ON true
ORDER BY f.property, f.role, f.detail
`;

interface Row {
  current_role: string;
  property: RoleViolationProperty | null;
  role: string | null;
  detail: string | null;
}

/**
 * Throws `RuntimeRoleError`, naming every failed property, unless the current role is safe.
 * `allowedRoleSettings` lists the stored settings the deployment expects, each as the exact
 * `name=value` entry of `pg_db_role_setting`.
 */
export async function assertRuntimeRole(
  client: RoleCheckClient,
  allowedRoleSettings: readonly string[] = [],
): Promise<void> {
  const { rows: result } = await client.query(QUERY, [APP_SCHEMA, allowedRoleSettings]);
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
