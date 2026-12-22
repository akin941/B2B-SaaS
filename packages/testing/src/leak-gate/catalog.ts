/**
 * The catalog leak gate: judges the END STATE of a migrated database, read from `pg_catalog`,
 * never from migration files. Every table must be provably tenant-isolated or on the allowlist,
 * and nothing may let an application role get around that. What it does not understand is a
 * violation.
 */
import { assertRuntimeRole, RuntimeRoleError } from '@aibos/db';
import {
  EXEMPTIBLE_RULES,
  type AllowlistEntry,
  type ReplacementPolicy,
  type RuleId,
} from './allowlist.ts';

export interface TableRef {
  schema: string;
  name: string;
}

export interface Violation {
  rule: RuleId;
  object: string;
  detail: string;
}

/** The part of a `pg` client the gate needs. */
export interface CatalogClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The roles the application connects as. Every grant rule covers all of them. */
export const APPLICATION_ROLES = ['app_runtime', 'app_auth'] as const;
export type ApplicationRole = (typeof APPLICATION_ROLES)[number];

export interface AuditOptions {
  /** One connection logged in as each application role, to the database being audited. */
  roleClients: Record<ApplicationRole, CatalogClient>;
  /** Fewer tenant tables than this means the discovery is broken. */
  minTenantTables: number;
}

const RUNTIME: ApplicationRole = 'app_runtime';
const OWNER = 'app_owner';
const APP_SCHEMA = 'app';
/** PostgreSQL's own schema: must stay empty; its default `USAGE` for PUBLIC is accepted. */
const BUILT_IN_SCHEMA = 'public';
/** Installed in every database by initdb. */
const BUILT_IN_EXTENSION = 'plpgsql';
const LANGUAGES = ['internal', 'c', 'sql', 'plpgsql'];
/** Trusted or not, never on any allowlist. */
const FORBIDDEN_EXTENSION = /^(.*_)?(plperl|pltcl|plpython)/;

/** What `pg_default_acl` must hold, no more and no less: `role schema type grantee privilege`. */
const DEFAULT_PRIVILEGES = [
  // Globally, functions: only the owner, so PUBLIC gets no EXECUTE.
  'app_owner * f app_owner EXECUTE',
  ...['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((p) => `app_owner app r app_runtime ${p}`),
  'app_owner app S app_runtime USAGE',
];

const USER_SCHEMA = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;
const RELATION = `format('%I.%I', n.nspname, c.relname)`;
const FUNCTION = `format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes))`;
const APP_ROLE_OIDS = `SELECT oid, rolname::text AS role FROM pg_roles WHERE rolname = ANY ($1)`;
const TENANT_ATTRIBUTE = (relation: string) =>
  `(SELECT a.attnum FROM pg_attribute a
     WHERE a.attrelid = ${relation} AND a.attname = 'tenant_id' AND NOT a.attisdropped)`;

interface Schema {
  schema: string;
  key: string;
  owner: string;
}

interface Relation {
  oid: string;
  schema: string;
  name: string;
  key: string;
  kind: string;
  owner: string;
  rls: boolean;
  forced: boolean;
  invoker: boolean;
  tenantType: string | null;
  tenantNotNull: boolean;
}

interface Policy {
  relation: string;
  name: string;
  permissive: boolean;
  command: string;
  roles: string[];
  using: string | null;
  check: string | null;
  /** Functions, operators, types and non-table relations of the application it depends on. */
  code: string[];
}

interface Index {
  relation: string;
  key: string;
  name: string;
  unique: boolean;
  usable: boolean;
  tenantFirst: boolean;
  tenantInKey: boolean;
}

interface ForeignKey {
  relation: string;
  target: string;
  key: string;
  paired: boolean;
  enforced: boolean;
}

interface Routine {
  schema: string;
  key: string;
  owner: string;
  definer: boolean;
  config: string[];
}

/** A finding before the allowlist. `final` ones cannot be exempted. */
interface Finding extends Violation {
  final?: boolean;
}

const QUERIES = {
  schemas: `
    SELECT n.nspname::text AS schema, quote_ident(n.nspname) AS key, r.rolname::text AS owner
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE ${USER_SCHEMA}`,
  relations: `
    SELECT c.oid::text AS oid, n.nspname::text AS schema, c.relname::text AS name,
           ${RELATION} AS key, c.relkind::text AS kind, r.rolname::text AS owner,
           c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           coalesce((SELECT o.option_value::boolean FROM pg_options_to_table(c.reloptions) o
                     WHERE o.option_name = 'security_invoker'), false) AS invoker,
           format_type(a.atttypid, NULL) AS "tenantType",
           coalesce(a.attnotnull AND NOT EXISTS (
             -- A NOT VALID constraint leaves the old NULLs where they are.
             SELECT FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'n'
               AND k.conkey = ARRAY[a.attnum] AND NOT k.convalidated), false) AS "tenantNotNull"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
    LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE ${USER_SCHEMA}`,
  policies: `
    SELECT ${RELATION} AS relation, p.polname::text AS name, p.polpermissive AS permissive,
           CASE p.polcmd WHEN '*' THEN 'ALL' WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                         WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' END AS command,
           ARRAY(SELECT coalesce(r.rolname::text, 'public') FROM unnest(p.polroles) u(oid)
                 LEFT JOIN pg_roles r ON r.oid = u.oid ORDER BY 1) AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS using,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check,
           ARRAY(SELECT DISTINCT pg_describe_object(d.refclassid, d.refobjid, 0)
                 FROM pg_depend d
                 WHERE d.classid = 'pg_policy'::regclass AND d.objid = p.oid
                   -- A domain runs its constraints' functions on a cast.
                   AND (d.refclassid IN ('pg_proc'::regclass, 'pg_operator'::regclass,
                                         'pg_type'::regclass)
                        OR d.refclassid = 'pg_class'::regclass AND EXISTS (
                          SELECT FROM pg_class t WHERE t.oid = d.refobjid AND t.relkind NOT IN ('r', 'p')))
                 ORDER BY 1) AS code
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  indexes: `
    SELECT ${RELATION} AS relation, format('%I.%I.%I', n.nspname, c.relname, x.relname) AS key,
           x.relname::text AS name, i.indisunique OR i.indisexclusion AS unique,
           i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AS usable,
           coalesce(i.indkey[0] = ${TENANT_ATTRIBUTE('c.oid')}, false) AS "tenantFirst",
           EXISTS (SELECT FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, place)
                   WHERE u.place <= i.indnkeyatts AND u.attnum = ${TENANT_ATTRIBUTE('c.oid')})
             AS "tenantInKey"
    FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
    JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA}`,
  foreignKeys: `
    SELECT ${RELATION} AS relation, format('%I.%I', tn.nspname, t.relname) AS target,
           format('%I.%I.%I', n.nspname, c.relname, k.conname) AS key, k.conenforced AS enforced,
           EXISTS (SELECT FROM unnest(k.conkey, k.confkey) u(source, target)
                   WHERE u.source = ${TENANT_ATTRIBUTE('c.oid')}
                     AND u.target = ${TENANT_ATTRIBUTE('t.oid')}) AS paired
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class t ON t.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
    WHERE ${USER_SCHEMA} AND k.contype = 'f' AND k.conparentid = 0`,
  functions: `
    SELECT n.nspname::text AS schema, ${FUNCTION} AS key, r.rolname::text AS owner,
           p.prosecdef AS definer, coalesce(p.proconfig, '{}') AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles r ON r.oid = p.proowner WHERE ${USER_SCHEMA}`,
  types: `
    SELECT n.nspname::text AS schema, format('%I.%I', n.nspname, t.typname) AS key
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE ${USER_SCHEMA} AND t.typtype IN ('e', 'd', 'r', 'm')`,
  triggers: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, g.tgname) AS key
    FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA} AND NOT g.tgisinternal`,
  rules: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, w.rulename) AS key
    FROM pg_rewrite w JOIN pg_class c ON c.oid = w.ev_class
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA} AND NOT (w.rulename = '_RETURN' AND c.relkind IN ('v', 'm'))`,
  // Grants to PUBLIC, and grants an application role could pass on.
  grants: `
    WITH roles AS (${APP_ROLE_OIDS}),
    acls(object, schema, acl) AS (
      SELECT quote_ident(n.nspname), n.nspname::text, n.nspacl FROM pg_namespace n
        WHERE ${USER_SCHEMA}
      UNION ALL SELECT ${RELATION}, NULL, c.relacl FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
      UNION ALL SELECT ${RELATION} || '.' || quote_ident(a.attname), NULL, a.attacl
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA} AND NOT a.attisdropped
      -- No ACL on a function means the built-in default, which includes PUBLIC.
      UNION ALL SELECT ${FUNCTION}, NULL, coalesce(p.proacl, acldefault('f', p.proowner))
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${USER_SCHEMA}
    )
    SELECT o.object, o.schema, g.privilege_type AS privilege, coalesce(r.role, 'PUBLIC') AS grantee
    FROM acls o CROSS JOIN LATERAL aclexplode(o.acl) g
    LEFT JOIN roles r ON r.oid = g.grantee
    WHERE g.grantee = 0 OR (r.oid IS NOT NULL AND g.is_grantable)`,
  // Effective privileges no application role may have, however they come.
  forbidden: `
    WITH roles AS (${APP_ROLE_OIDS}),
    relations AS (
      SELECT c.oid, c.relkind, n.nspname, ${RELATION} AS key
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
    )
    SELECT r.role, p.name AS privilege, c.key AS object
      FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(name)
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND CASE WHEN p.name = 'REFERENCES' THEN has_any_column_privilege(r.oid, c.oid, p.name)
                 ELSE has_table_privilege(r.oid, c.oid, p.name) END
    UNION ALL
    -- SELECT and UPDATE on a sequence read and move a counter shared by every tenant.
    SELECT r.role, p.name, c.key FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('SELECT'), ('UPDATE')) p(name)
      WHERE CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, p.name) ELSE false END
    UNION ALL
    SELECT r.role, p.name, c.key FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(name)
      WHERE c.nspname = 'migrations' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND CASE WHEN p.name = 'DELETE' THEN has_table_privilege(r.oid, c.oid, p.name)
                 ELSE has_any_column_privilege(r.oid, c.oid, p.name) END
    UNION ALL
    SELECT r.role, 'USAGE', c.key FROM roles r CROSS JOIN relations c
      WHERE c.nspname = 'migrations'
        AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, 'USAGE') ELSE false END
    UNION ALL
    SELECT r.role, 'USAGE', 'migrations' FROM roles r JOIN pg_namespace n ON n.nspname = 'migrations'
      WHERE has_schema_privilege(r.oid, n.oid, 'USAGE')
    UNION ALL
    SELECT r.role, 'CREATE', quote_ident(n.nspname) FROM roles r CROSS JOIN pg_namespace n
      WHERE n.nspname !~ '^pg_(toast_)?temp_' AND has_schema_privilege(r.oid, n.oid, 'CREATE')
    UNION ALL
    SELECT r.role, p.name, 'database' FROM roles r CROSS JOIN (VALUES ('CREATE'), ('TEMPORARY')) p(name)
      WHERE has_database_privilege(r.oid, current_database(), p.name)`,
  // app_auth works before a tenant is chosen: it holds nothing unless the allowlist says so.
  authPrivileges: `
    WITH role AS (SELECT oid FROM pg_roles WHERE rolname = 'app_auth'),
    held(object, privilege) AS (
      SELECT quote_ident(n.nspname), 'USAGE' FROM role r CROSS JOIN pg_namespace n
        WHERE ${USER_SCHEMA} AND n.nspname <> 'public' AND has_schema_privilege(r.oid, n.oid, 'USAGE')
      UNION ALL
      SELECT ${RELATION}, p.name FROM role r CROSS JOIN pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(name)
        WHERE ${USER_SCHEMA} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND CASE WHEN p.name = 'DELETE' THEN has_table_privilege(r.oid, c.oid, p.name)
                   ELSE has_any_column_privilege(r.oid, c.oid, p.name) END
      UNION ALL
      SELECT ${RELATION}, 'USAGE' FROM role r CROSS JOIN pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${USER_SCHEMA}
          AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, 'USAGE') ELSE false END
      UNION ALL
      SELECT ${FUNCTION}, 'EXECUTE' FROM role r CROSS JOIN pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE ${USER_SCHEMA} AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
    )
    SELECT object, string_agg(privilege, ', ' ORDER BY privilege) AS privileges
    FROM held GROUP BY object`,
  defaults: `
    SELECT format('%s %s %s %s %s', r.rolname, coalesce(n.nspname, '*'), d.defaclobjtype,
                  coalesce(g.rolname, 'PUBLIC'), a.privilege_type)
           || CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END AS entry
    FROM pg_default_acl d JOIN pg_roles r ON r.oid = d.defaclrole
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    LEFT JOIN pg_roles g ON g.oid = a.grantee`,
  extensions: `SELECT extname::text AS name FROM pg_extension`,
  extensionFunctions: `
    WITH roles AS (${APP_ROLE_OIDS})
    SELECT ${FUNCTION} AS key, x.extname::text AS extension, r.role
    FROM pg_depend d JOIN pg_extension x ON x.oid = d.refobjid
    JOIN pg_proc p ON p.oid = d.objid JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN roles r
    WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_extension'::regclass
      AND d.deptype = 'e' AND x.extname <> '${BUILT_IN_EXTENSION}'
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
  languages: `SELECT lanname::text AS name FROM pg_language`,
  // Partitions are judged like any table; the older inheritance also shows a child's rows through
  // the parent, under the parent's policies only.
  inherited: `
    SELECT ${RELATION} AS key FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class parent ON parent.oid = i.inhparent
    WHERE ${USER_SCHEMA} AND c.relkind IN ('r', 'f') AND parent.relkind = 'r'`,
};

/**
 * The tenant policy expression as this server prints it: a throwaway table in the same database,
 * with the same `search_path`, so nothing about PostgreSQL's formatting is assumed.
 */
async function canonicalExpression(client: CatalogClient): Promise<string> {
  const expression = `tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)`;
  await client.query('CREATE TEMPORARY TABLE leak_gate_reference (tenant_id uuid)');
  await client.query(
    `CREATE POLICY reference ON leak_gate_reference USING (${expression}) WITH CHECK (${expression})`,
  );
  const { rows } = await client.query(
    `SELECT pg_get_expr(polqual, polrelid) AS using FROM pg_policy
     WHERE polrelid = 'pg_temp.leak_gate_reference'::regclass`,
  );
  const [row] = rows as { using: string | null }[];
  if (!row?.using) throw new Error('Leak gate: the reference policy could not be read back');
  return row.using;
}

async function readCatalog(client: CatalogClient) {
  const read = async <T>(query: string, values?: unknown[]): Promise<T[]> =>
    (await client.query(query, values)).rows as T[];
  const roles = [[...APPLICATION_ROLES]];
  return {
    canonical: await canonicalExpression(client),
    roles: await read<{ role: string; bypass: boolean }>(
      `SELECT rolname::text AS role, rolsuper OR rolbypassrls AS bypass FROM pg_roles
       WHERE rolname = ANY ($1)`,
      [[...APPLICATION_ROLES, OWNER]],
    ),
    schemas: await read<Schema>(QUERIES.schemas),
    relations: await read<Relation>(QUERIES.relations),
    policies: await read<Policy>(QUERIES.policies),
    indexes: await read<Index>(QUERIES.indexes),
    foreignKeys: await read<ForeignKey>(QUERIES.foreignKeys),
    functions: await read<Routine>(QUERIES.functions),
    types: await read<{ schema: string; key: string }>(QUERIES.types),
    triggers: await read<{ key: string }>(QUERIES.triggers),
    rules: await read<{ key: string }>(QUERIES.rules),
    grants: await read<{
      object: string;
      schema: string | null;
      privilege: string;
      grantee: string;
    }>(QUERIES.grants, roles),
    forbidden: await read<{ role: string; privilege: string; object: string }>(
      QUERIES.forbidden,
      roles,
    ),
    authPrivileges: await read<{ object: string; privileges: string }>(QUERIES.authPrivileges),
    defaults: await read<{ entry: string }>(QUERIES.defaults),
    extensions: await read<{ name: string }>(QUERIES.extensions),
    extensionFunctions: await read<{ key: string; extension: string; role: string }>(
      QUERIES.extensionFunctions,
      roles,
    ),
    languages: await read<{ name: string }>(QUERIES.languages),
    inherited: await read<{ key: string }>(QUERIES.inherited),
  };
}

type Catalog = Awaited<ReturnType<typeof readCatalog>>;

/** One consistent view of the catalog; the reference table is rolled back with it. */
async function snapshot(client: CatalogClient): Promise<{ database: string; catalog: Catalog }> {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  try {
    // Nothing a migration created can shadow a name, and every other name comes out qualified.
    await client.query('SET LOCAL search_path = pg_catalog, pg_temp');
    const { rows } = await client.query('SELECT current_database()::text AS database');
    const [row] = rows as { database: string }[];
    return { database: row?.database ?? '', catalog: await readCatalog(client) };
  } finally {
    await client.query('ROLLBACK');
  }
}

/** `assertRuntimeRole` on a connection that really is that role, in that database. */
async function checkRole(
  role: ApplicationRole,
  client: CatalogClient,
  database: string,
): Promise<Finding[]> {
  const found = (detail: string): Finding[] => [{ rule: 'runtime-role', object: role, detail }];
  const { rows } = await client.query(
    `SELECT current_user::text AS role, pg_catalog.current_database()::text AS database`,
    [],
  );
  const [row] = rows as { role: string; database: string }[];
  if (row?.role !== role || row.database !== database) {
    return found(`the connection given for ${role} is not that role in the audited database`);
  }
  try {
    await assertRuntimeRole({ query: (text, values) => client.query(text, values) });
  } catch (error) {
    if (!(error instanceof RuntimeRoleError)) throw error;
    return found(error.message);
  }
  return [];
}

/** Why the entry is not acceptable, or nothing. */
function invalidEntry(entry: AllowlistEntry): string | undefined {
  if (entry.reason.trim() === '') return 'entry without a reason';
  if (entry.object.trim() === '' || /[*%]/.test(entry.object)) return 'not one named object';
  if (entry.exempts.length === 0) return 'entry exempts no rule';
  const rule = entry.exempts.find((r) => !(EXEMPTIBLE_RULES as readonly string[]).includes(r));
  if (rule !== undefined) return `rule ${rule} cannot be exempted`;
  if (entry.replacement && !entry.exempts.includes('policy-exact')) {
    return 'a replacement policy needs policy-exact in exempts';
  }
  if (entry.exempts.includes('extension') && FORBIDDEN_EXTENSION.test(entry.object)) {
    return 'this extension may never be allowed';
  }
  return undefined;
}

const describePolicy = (p: Policy | ReplacementPolicy): string =>
  JSON.stringify([p.name, [...p.roles].sort(), p.command, p.using, p.check]);

/** Why the table's policies are not exactly the tenant policy. */
function tenantPolicyProblems(policies: Policy[], canonical: string): string[] {
  const [policy] = policies;
  if (!policy) return ['no policy'];
  // Another permissive policy is OR-ed in, whatever role it names; a restrictive one runs its
  // own expression over rows of every tenant.
  if (policies.length > 1) {
    return [
      `expected one policy, found ${String(policies.length)}: ${policies.map((p) => p.name).join(', ')}`,
    ];
  }
  const problems: string[] = [];
  if (!policy.permissive) problems.push('not permissive');
  if (policy.command !== 'ALL') problems.push(`for ${policy.command}, not ALL`);
  if (policy.roles.join() !== RUNTIME) {
    problems.push(`to ${policy.roles.join(', ')}, not to ${RUNTIME} alone`);
  }
  if (policy.using !== canonical) problems.push(`USING is ${policy.using ?? 'missing'}`);
  if (policy.check !== canonical) problems.push(`WITH CHECK is ${policy.check ?? 'missing'}`);
  return problems;
}

/** A search_path that no caller and no other schema's owner can steer. */
function fixedSearchPath(config: string[]): boolean {
  const setting = config.find((c) => c.startsWith('search_path='));
  if (setting === undefined) return false;
  const value = setting.slice('search_path='.length);
  if (value === '""') return true;
  const path = value.split(',').map((part) => part.trim().replace(/^"(.*)"$/, '$1'));
  return (
    path.every((part) => ['pg_catalog', APP_SCHEMA, 'pg_temp'].includes(part)) &&
    // Unlisted, pg_temp is searched first.
    path.at(-1) === 'pg_temp'
  );
}

interface Judged {
  findings: Finding[];
  tenantTables: TableRef[];
}

/** Every rule over the catalog. `entryFor` finds the valid entry that frees an object. */
function judge(
  catalog: Catalog,
  entryFor: (rule: RuleId, object: string) => AllowlistEntry | undefined,
): Judged {
  const findings: Finding[] = [];
  const add = (rule: RuleId, object: string, detail: string, final = false) => {
    findings.push({ rule, object, detail, final });
  };
  const exempt = (rule: RuleId, object: string) => entryFor(rule, object) !== undefined;

  if (!catalog.schemas.some((s) => s.schema === APP_SCHEMA)) {
    add('empty-catalog', APP_SCHEMA, 'the application schema was not found', true);
  }
  for (const role of [...APPLICATION_ROLES, OWNER]) {
    const found = catalog.roles.find((r) => r.role === role);
    if (!found) add('runtime-role', role, 'role not found', true);
    else if (found.bypass) add('runtime-role', role, 'superuser or BYPASSRLS', true);
  }

  for (const { schema, key, owner } of catalog.schemas) {
    if (schema === BUILT_IN_SCHEMA) continue;
    if (schema !== APP_SCHEMA) add('unknown-schema', key, 'neither app nor allowlisted');
    if (owner !== OWNER) add('owner', key, `schema owned by ${owner}`);
  }
  for (const { schema, key } of [...catalog.relations, ...catalog.functions, ...catalog.types]) {
    if (schema === BUILT_IN_SCHEMA) add('unknown-schema', key, 'public must stay empty');
  }

  const tenantTables: TableRef[] = [];
  const isTable = (r: Relation) => r.kind === 'r' || r.kind === 'p';
  for (const relation of catalog.relations) {
    const { key, kind, owner } = relation;
    // Indexes are judged with their table; composite and TOAST types hold no rows of their own.
    if (['i', 'I', 'c', 't'].includes(kind)) continue;
    if (!['r', 'p', 'v', 'm', 'f', 'S'].includes(kind)) {
      add('unknown-relation', key, `relation kind "${kind}" is not understood`, true);
      continue;
    }
    if (owner !== OWNER) add('owner', key, `owned by ${owner}`);
    if (kind === 'v' && !relation.invoker) {
      add('view-invoker', key, 'view without security_invoker = true');
    }
    if (kind === 'm')
      add('view-invoker', key, 'materialized view: row-level security cannot apply');
    if (kind === 'f') add('view-invoker', key, 'foreign table: row-level security cannot apply');
    if (!isTable(relation)) continue;

    if (!exempt('tenant-column', key)) {
      tenantTables.push({ schema: relation.schema, name: relation.name });
    }
    if (relation.tenantType === null) add('tenant-column', key, 'no tenant_id column');
    else if (relation.tenantType !== 'uuid') {
      add('tenant-column', key, `tenant_id is ${relation.tenantType}, not uuid`);
    } else if (!relation.tenantNotNull) add('tenant-column', key, 'tenant_id is not NOT NULL');
    if (!relation.rls) add('rls-enabled', key, 'row-level security is not enabled');
    if (!relation.forced) add('rls-forced', key, 'row-level security is not forced');

    const policies = catalog.policies.filter((p) => p.relation === key);
    const replacement = entryFor('policy-exact', key)?.replacement;
    if (replacement) {
      // The finding the entry answers; its replacement is judged here and cannot be exempted.
      add('policy-exact', key, 'replaced by the allowlist');
      const [policy] = policies;
      if (
        !policy ||
        policies.length !== 1 ||
        !policy.permissive ||
        describePolicy(policy) !== describePolicy(replacement)
      ) {
        add(
          'policy-exact',
          key,
          `not the replacement policy: ${policies.map(describePolicy).join(' ') || 'no policy'}`,
          true,
        );
      } else if (policy.code.length > 0) {
        // Its text stays the same while what it calls changes.
        add('policy-exact', key, `replacement policy depends on ${policy.code.join(', ')}`, true);
      }
    } else {
      const problems = tenantPolicyProblems(policies, catalog.canonical);
      if (problems.length > 0) add('policy-exact', key, problems.join('; '));
    }

    if (!catalog.indexes.some((i) => i.relation === key && i.tenantFirst && i.usable)) {
      add('tenant-index', key, 'no valid, non-partial index starts with tenant_id');
    }
  }

  for (const { key } of catalog.inherited) {
    add('unknown-relation', key, 'table inheritance is not understood', true);
  }

  for (const index of catalog.indexes) {
    if (index.unique && !index.tenantInKey) {
      add('tenant-unique', index.key, `unique index ${index.name} without tenant_id`);
    }
  }

  // A table is global only when an entry says so.
  const global = (table: string) => exempt('tenant-column', table);
  for (const { target, key, paired, enforced } of catalog.foreignKeys) {
    if (global(target)) continue;
    if (!paired) add('composite-fk', key, `does not pair tenant_id with tenant_id of ${target}`);
    else if (!enforced) add('composite-fk', key, 'NOT ENFORCED');
  }

  for (const { key, owner, definer, config } of catalog.functions) {
    if (owner !== OWNER) add('owner', key, `owned by ${owner}`);
    if (!definer) continue;
    add('definer-function', key, 'SECURITY DEFINER');
    if (exempt('definer-function', key) && !fixedSearchPath(config)) {
      add('definer-function', key, 'SECURITY DEFINER without a fixed, safe search_path', true);
    }
  }

  for (const { key } of catalog.triggers) add('table-trigger', key, 'trigger: code run by writes');
  for (const { key } of catalog.rules) add('table-rule', key, 'rule: rewrites statements');

  for (const { object, schema, privilege, grantee } of catalog.grants) {
    if (grantee === 'PUBLIC' && schema === BUILT_IN_SCHEMA && privilege === 'USAGE') continue;
    const detail =
      grantee === 'PUBLIC'
        ? `${privilege} granted to PUBLIC`
        : `${grantee} may pass on ${privilege}`;
    add('runtime-grants', object, detail, true);
  }
  for (const { role, privilege, object } of catalog.forbidden) {
    add('runtime-grants', object, `${role} has ${privilege}`, true);
  }
  for (const { object, privileges } of catalog.authPrivileges) {
    add('auth-grants', object, `app_auth has ${privileges}`);
  }

  const defaults = new Set(catalog.defaults.map((d) => d.entry));
  for (const entry of defaults) {
    if (!DEFAULT_PRIVILEGES.includes(entry)) {
      add('default-privileges', OWNER, `unexpected default privilege: ${entry}`, true);
    }
  }
  for (const entry of DEFAULT_PRIVILEGES) {
    if (!defaults.has(entry)) {
      // Without the global function entry the built-in default applies again: PUBLIC.
      add('default-privileges', OWNER, `missing default privilege: ${entry}`, true);
    }
  }

  for (const { name } of catalog.extensions) {
    if (name === BUILT_IN_EXTENSION) continue;
    add(
      'extension',
      name,
      FORBIDDEN_EXTENSION.test(name) ? 'forbidden extension' : 'not allowlisted',
      FORBIDDEN_EXTENSION.test(name),
    );
  }
  for (const { key, extension, role } of catalog.extensionFunctions) {
    add('extension-function', key, `${role} may execute this function of ${extension}`);
  }
  for (const { name } of catalog.languages) {
    if (!LANGUAGES.includes(name)) add('language', name, 'language is not allowed', true);
  }

  return { findings, tenantTables };
}

export async function auditCatalog(
  client: CatalogClient,
  allowlist: readonly AllowlistEntry[],
  { roleClients, minTenantTables }: AuditOptions,
): Promise<{ tenantTables: TableRef[]; violations: Violation[] }> {
  const { database, catalog } = await snapshot(client);

  const findings: Finding[] = [];
  /** `rule object` to the valid entry that exempts it. */
  const exemptions = new Map<string, AllowlistEntry>();
  for (const entry of allowlist) {
    const problem = invalidEntry(entry);
    const keys = entry.exempts.map((rule) => `${rule} ${entry.object}`);
    const repeated = keys.some((key) => exemptions.has(key)) ? 'listed twice' : undefined;
    const why = problem ?? repeated;
    if (why !== undefined) {
      findings.push({ rule: 'stale-allowlist', object: entry.object, detail: why });
      continue;
    }
    for (const key of keys) exemptions.set(key, entry);
  }

  const used = new Set<string>();
  const judged = judge(catalog, (rule, object) => exemptions.get(`${rule} ${object}`));
  for (const finding of judged.findings) {
    const key = `${finding.rule} ${finding.object}`;
    if (!finding.final && exemptions.has(key)) used.add(key);
    else findings.push(finding);
  }
  for (const [key, entry] of exemptions) {
    if (!used.has(key)) {
      const rule = key.slice(0, key.indexOf(' '));
      findings.push({
        rule: 'stale-allowlist',
        object: entry.object,
        detail: `nothing to exempt from ${rule}`,
      });
    }
  }

  for (const role of APPLICATION_ROLES) {
    findings.push(...(await checkRole(role, roleClients[role], database)));
  }
  const found = judged.tenantTables.length;
  if (found < minTenantTables) {
    findings.push({
      rule: 'min-tenant-tables',
      object: 'tenant tables',
      detail: `found ${String(found)}, expected at least ${String(minTenantTables)}`,
    });
  }

  const violations = findings
    .map(({ rule, object, detail }) => ({ rule, object, detail }))
    .sort((a, b) =>
      `${a.rule} ${a.object} ${a.detail}`.localeCompare(`${b.rule} ${b.object} ${b.detail}`),
    );
  return { tenantTables: judged.tenantTables, violations };
}
