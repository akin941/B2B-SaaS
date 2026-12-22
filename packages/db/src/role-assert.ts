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
  | 'predefined-role'
  | 'assumed-role'
  | 'schema-missing';

export interface RoleViolation {
  property: RoleViolationProperty;
  /** The role that has the property: the current role or one it is a member of. */
  role: string;
}

export class RuntimeRoleError extends Error {
  override readonly name = 'RuntimeRoleError';
  readonly role: string;
  readonly violations: readonly RoleViolation[];

  constructor(role: string, violations: readonly RoleViolation[]) {
    const details = violations.map((v) =>
      v.role === role ? v.property : `${v.property} (via ${v.role})`,
    );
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
app_schema AS (
  SELECT n.oid, n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname = $1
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
  -- Predefined roles carry powers (server programs and files, all data) that no attribute shows.
  UNION ALL SELECT 'predefined-role', rolname FROM roles WHERE starts_with(rolname, 'pg_')
  -- After SET ROLE the session can always go back to the role that logged in.
  UNION ALL SELECT 'assumed-role', session_user WHERE session_user <> current_user
  -- Without the schema the ownership checks would pass by finding nothing.
  UNION ALL SELECT 'schema-missing', current_user WHERE NOT EXISTS (SELECT FROM app_schema)
)
SELECT current_user AS current_role, v.property, v.role
FROM (SELECT) AS one LEFT JOIN violations v ON true
ORDER BY v.property, v.role
`;

interface Row {
  current_role: string;
  property: RoleViolationProperty | null;
  role: string | null;
}

/** Throws `RuntimeRoleError`, naming every failed property, unless the current role is safe. */
export async function assertRuntimeRole(client: RoleCheckClient): Promise<void> {
  const rows = (await client.query(QUERY, [APP_SCHEMA])).rows as Row[];
  const [first] = rows;
  // No row at all means the catalog was not really queried: fail closed.
  if (!first) throw new Error('Runtime role check returned no result');
  const violations = rows.flatMap(({ property, role }) =>
    property === null || role === null ? [] : [{ property, role }],
  );
  if (violations.length > 0) throw new RuntimeRoleError(first.current_role, violations);
}
