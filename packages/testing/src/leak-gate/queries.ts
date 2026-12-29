/** Everything the leak gate reads from `pg_catalog`, in one consistent view. */

/** The part of a `pg` client the gate needs. */
export interface CatalogClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The roles the application connects as. Every grant rule covers all of them. */
export const APPLICATION_ROLES = ['app_runtime', 'app_auth', 'app_queue'] as const;
export type ApplicationRole = (typeof APPLICATION_ROLES)[number];

export const OWNER = 'app_owner';
/** Every other role may neither hold a grant nor log in, bypass RLS or own anything. */
export const KNOWN_ROLES: readonly string[] = [OWNER, ...APPLICATION_ROLES];

/** Installed in every database by initdb. */
export const BUILT_IN_EXTENSION = 'plpgsql';

const USER_SCHEMA = `n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;
const RELATION = `format('%I.%I', n.nspname, c.relname)`;
const FUNCTION = `format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes))`;
const APP_ROLE_OIDS = `SELECT oid, rolname::text AS role FROM pg_roles WHERE rolname = ANY ($1)`;
const CURRENT_DATABASE = `(SELECT oid FROM pg_database WHERE datname = current_database())`;
/** What a policy, or a function it runs, can depend on that is code or can change meaning. */
const CODE_CLASSES = `('pg_proc'::regclass, 'pg_operator'::regclass, 'pg_type'::regclass,
                       'pg_collation'::regclass, 'pg_class'::regclass)`;
const TENANT_ATTRIBUTE = (relation: string) =>
  `(SELECT a.attnum FROM pg_attribute a
     WHERE a.attrelid = ${relation} AND a.attname = 'tenant_id' AND NOT a.attisdropped)`;

export interface Role {
  role: string;
  /** `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION`. */
  attributes: string[];
}

export interface Schema {
  schema: string;
  key: string;
  owner: string;
}

export interface Relation {
  oid: string;
  schema: string;
  name: string;
  key: string;
  kind: string;
  partition: boolean;
  owner: string;
  rls: boolean;
  forced: boolean;
  invoker: boolean;
  tenantType: string | null;
  tenantNotNull: boolean;
  /** The columns that are `uuid` and, for every row, `NOT NULL`. */
  uuidColumns: string[];
  /** The default (or generation) expression of `tenant_id`, and whether it runs application code. */
  tenantDefault: string | null;
  tenantDefaultCode: boolean;
}

export interface Policy {
  id: string;
  relation: string;
  name: string;
  permissive: boolean;
  command: string;
  roles: string[];
  using: string | null;
  check: string | null;
}

/** An object of the application a policy depends on, directly or through a function. */
export interface PolicyCode {
  policy: string;
  object: string;
  /** Only for a function whose SQL-standard body shows what it calls in turn. */
  sha256: string | null;
}

export interface Index {
  relation: string;
  key: string;
  name: string;
  unique: boolean;
  primary: boolean;
  usable: boolean;
  tenantFirst: boolean;
  tenantInKey: boolean;
  /** `name type` of every column of the key, in order. */
  columns: string[];
}

export interface ForeignKey {
  schema: string;
  /** The table it is on. */
  source: string;
  targetSchema: string;
  target: string;
  key: string;
  /** The column of the target that `tenant_id` is paired with, or null. */
  tenantTarget: string | null;
  enforced: boolean;
  validated: boolean;
  /** `ON DELETE` or `ON UPDATE` sets `tenant_id` to its default or to NULL. */
  setsTenant: boolean;
  /** The actions, where they are more than a refusal: `ON DELETE CASCADE`, for one. */
  actions: string[];
}

export interface Routine {
  schema: string;
  key: string;
  owner: string;
  definer: boolean;
  config: string[];
  /** Of its definition; null for an aggregate or window function, which has none to print. */
  sha256: string | null;
}

export interface Trigger {
  key: string;
  definition: string;
  /** `O`: fires in an ordinary session. */
  enabled: string;
  /** Of the definition of its function. */
  sha256: string;
}

export interface Grant {
  object: string;
  /** Set for a grant on a schema itself. */
  schema: string | null;
  type: boolean;
  privilege: string;
  grantee: string;
  /** Whether the grantee is the owner of the object. */
  own: boolean;
  grantable: boolean;
}

/** One effective privilege of an application role. */
export interface Held {
  object: string;
  schema: string;
  role: ApplicationRole;
  privilege: string;
  /** Null for the whole object, else the columns it is limited to. */
  columns: string[] | null;
}

const QUERIES = {
  roles: `
    SELECT rolname::text AS role,
           array_remove(ARRAY[
             CASE WHEN rolsuper THEN 'SUPERUSER' END,
             CASE WHEN rolbypassrls THEN 'BYPASSRLS' END,
             CASE WHEN rolcreaterole THEN 'CREATEROLE' END,
             CASE WHEN rolcreatedb THEN 'CREATEDB' END,
             CASE WHEN rolreplication THEN 'REPLICATION' END], NULL) AS attributes
    FROM pg_roles WHERE rolname = ANY ($1)`,
  memberships: `
    SELECT m.rolname::text AS member, r.rolname::text AS role
    FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member JOIN pg_roles r ON r.oid = a.roleid
    WHERE m.rolname = ANY ($1)`,
  // Roles are cluster-wide. 10 is the bootstrap superuser; `pg_` roles are PostgreSQL's own.
  unknownRoles: `
    SELECT role, why FROM (
      SELECT r.rolname::text AS role,
             array_remove(ARRAY[
               CASE WHEN r.rolcanlogin THEN 'LOGIN' END,
               CASE WHEN r.rolbypassrls THEN 'BYPASSRLS' END,
               CASE WHEN r.rolsuper THEN 'SUPERUSER' END,
               CASE WHEN EXISTS (
                 SELECT FROM pg_shdepend d
                 WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid
                   AND d.deptype = 'o' AND d.dbid IN (0, ${CURRENT_DATABASE})
               ) THEN 'ownership' END], NULL) AS why
      FROM pg_roles r
      WHERE r.oid <> 10 AND r.rolname !~ '^pg_' AND r.rolname <> ALL ($1)
    ) other WHERE cardinality(why) > 0`,
  schemas: `
    SELECT n.nspname::text AS schema, quote_ident(n.nspname) AS key, r.rolname::text AS owner
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE ${USER_SCHEMA}`,
  relations: `
    SELECT c.oid::text AS oid, n.nspname::text AS schema, c.relname::text AS name,
           ${RELATION} AS key, c.relkind::text AS kind, c.relispartition AS partition,
           r.rolname::text AS owner,
           c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           coalesce((SELECT o.option_value::boolean FROM pg_options_to_table(c.reloptions) o
                     WHERE o.option_name = 'security_invoker'), false) AS invoker,
           format_type(a.atttypid, NULL) AS "tenantType",
           coalesce(a.attnotnull AND NOT EXISTS (
             -- A NOT VALID constraint leaves the old NULLs where they are.
             SELECT FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'n'
               AND k.conkey = ARRAY[a.attnum] AND NOT k.convalidated), false) AS "tenantNotNull",
           ARRAY(SELECT u.attname::text FROM pg_attribute u
                 WHERE u.attrelid = c.oid AND u.attnum > 0 AND NOT u.attisdropped
                   AND u.atttypid = 'uuid'::regtype AND u.attnotnull AND NOT EXISTS (
                     SELECT FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'n'
                       AND k.conkey = ARRAY[u.attnum] AND NOT k.convalidated)
                 ORDER BY 1) AS "uuidColumns",
           pg_get_expr(d.adbin, d.adrelid) AS "tenantDefault",
           -- NULLIF prints without its operator. What PostgreSQL ships is not recorded here.
           EXISTS (SELECT FROM pg_depend e WHERE e.classid = 'pg_attrdef'::regclass
                     AND e.objid = d.oid AND e.refclassid <> 'pg_class'::regclass)
             AS "tenantDefaultCode"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
    LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE ${USER_SCHEMA}
    -- One order for every run: findings and the tables checked are compared as lists.
    ORDER BY n.nspname, c.relname`,
  policies: `
    SELECT p.oid::text AS id, ${RELATION} AS relation, p.polname::text AS name,
           p.polpermissive AS permissive,
           CASE p.polcmd WHEN '*' THEN 'ALL' WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                         WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' END AS command,
           ARRAY(SELECT coalesce(r.rolname::text, 'public') FROM unnest(p.polroles) u(oid)
                 LEFT JOIN pg_roles r ON r.oid = u.oid ORDER BY 1) AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS using,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  // PostgreSQL prints some operators (the one inside nullif) without their name, so the text of a
  // policy does not show everything it runs. pg_depend does; built-in objects are not listed there.
  policyCode: `
    WITH RECURSIVE code(policy, class, id) AS (
      SELECT d.objid, d.refclassid, d.refobjid FROM pg_depend d
      WHERE d.classid = 'pg_policy'::regclass AND d.refclassid IN ${CODE_CLASSES}
      UNION
      SELECT x.policy, d.refclassid, d.refobjid
      FROM code x JOIN pg_depend d ON d.classid = x.class AND d.objid = x.id
      WHERE x.class = 'pg_proc'::regclass AND d.refclassid IN ${CODE_CLASSES}
    )
    SELECT x.policy::text AS policy, pg_describe_object(x.class, x.id, 0) AS object,
           CASE WHEN x.class = 'pg_proc'::regclass THEN (
             SELECT encode(sha256(convert_to(pg_get_functiondef(f.oid), 'UTF8')), 'hex')
             FROM pg_proc f WHERE f.oid = x.id AND f.prokind = 'f' AND f.prosqlbody IS NOT NULL
           ) END AS sha256
    FROM code x
    -- Tables hold rows, not code, and are judged themselves.
    WHERE NOT (x.class = 'pg_class'::regclass AND EXISTS (
      SELECT FROM pg_class t WHERE t.oid = x.id AND t.relkind IN ('r', 'p')))
    ORDER BY 1, 2`,
  indexes: `
    SELECT ${RELATION} AS relation, format('%I.%I.%I', n.nspname, c.relname, x.relname) AS key,
           x.relname::text AS name, i.indisunique OR i.indisexclusion AS unique,
           i.indisprimary AS primary,
           i.indisvalid AND i.indisready AND i.indislive AND i.indpred IS NULL AS usable,
           coalesce(i.indkey[0] = ${TENANT_ATTRIBUTE('c.oid')}, false) AS "tenantFirst",
           EXISTS (SELECT FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, place)
                   WHERE u.place <= i.indnkeyatts AND u.attnum = ${TENANT_ATTRIBUTE('c.oid')})
             AS "tenantInKey",
           ARRAY(SELECT format('%s %s', a.attname, format_type(a.atttypid, NULL))
                 FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, place)
                 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.attnum
                 WHERE u.place <= i.indnkeyatts ORDER BY u.place) AS columns
    FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
    JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA}`,
  foreignKeys: `
    SELECT n.nspname::text AS schema, ${RELATION} AS source, tn.nspname::text AS "targetSchema",
           format('%I.%I', tn.nspname, t.relname) AS target,
           format('%I.%I.%I', n.nspname, c.relname, k.conname) AS key,
           k.conenforced AS enforced, k.convalidated AS validated,
           -- Without a column list the action sets every referencing column; ON UPDATE has no list.
           coalesce(
             (k.confdeltype IN ('n', 'd') AND ${TENANT_ATTRIBUTE('c.oid')}
                = ANY (coalesce(nullif(k.confdelsetcols, '{}'), k.conkey)))
             OR (k.confupdtype IN ('n', 'd') AND ${TENANT_ATTRIBUTE('c.oid')} = ANY (k.conkey)),
             false) AS "setsTenant",
           ARRAY(SELECT format('ON %s %s', a.event, CASE a.action WHEN 'c' THEN 'CASCADE'
                               WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END)
                 FROM (VALUES ('DELETE', k.confdeltype), ('UPDATE', k.confupdtype)) a(event, action)
                 WHERE a.action NOT IN ('a', 'r')) AS actions,
           (SELECT a.attname::text FROM unnest(k.conkey, k.confkey) u(source, target)
            JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.target
            WHERE u.source = ${TENANT_ATTRIBUTE('c.oid')}) AS "tenantTarget"
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class t ON t.oid = k.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
    WHERE ${USER_SCHEMA} AND k.contype = 'f' AND k.conparentid = 0`,
  functions: `
    SELECT n.nspname::text AS schema, ${FUNCTION} AS key, r.rolname::text AS owner,
           p.prosecdef AS definer, coalesce(p.proconfig, '{}') AS config,
           CASE WHEN p.prokind IN ('f', 'p') THEN
             encode(sha256(convert_to(pg_get_functiondef(p.oid), 'UTF8')), 'hex') END AS sha256
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles r ON r.oid = p.proowner WHERE ${USER_SCHEMA}`,
  types: `
    SELECT n.nspname::text AS schema, format('%I.%I', n.nspname, t.typname) AS key,
           r.rolname::text AS owner
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_roles r ON r.oid = t.typowner
    WHERE ${USER_SCHEMA} AND t.typtype IN ('e', 'd', 'r', 'm')`,
  // What each view and materialized view reads in another schema of the application.
  viewSources: `
    SELECT DISTINCT ${RELATION} AS key, n.nspname::text AS schema, s.nspname::text AS source
    FROM pg_rewrite w JOIN pg_class c ON c.oid = w.ev_class
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = w.oid
    JOIN pg_namespace s ON s.oid = CASE d.refclassid
      WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.refobjid)
      WHEN 'pg_proc'::regclass THEN (SELECT pronamespace FROM pg_proc WHERE oid = d.refobjid)
    END
    WHERE ${USER_SCHEMA} AND c.relkind IN ('v', 'm') AND s.oid <> n.oid
      AND s.nspname !~ '^pg_' AND s.nspname <> 'information_schema'`,
  triggers: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, g.tgname) AS key,
           pg_get_triggerdef(g.oid) AS definition, g.tgenabled::text AS enabled,
           encode(sha256(convert_to(pg_get_functiondef(g.tgfoid), 'UTF8')), 'hex') AS sha256
    FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA} AND NOT g.tgisinternal`,
  rules: `
    SELECT format('%I.%I.%I', n.nspname, c.relname, w.rulename) AS key
    FROM pg_rewrite w JOIN pg_class c ON c.oid = w.ev_class
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA} AND NOT (w.rulename = '_RETURN' AND c.relkind IN ('v', 'm'))`,
  // Every explicit grant in a schema of the application, and the built-in ones of functions.
  grants: `
    WITH acls(object, schema, type, owner, acl) AS (
      SELECT quote_ident(n.nspname), n.nspname::text, false, n.nspowner, n.nspacl
        FROM pg_namespace n WHERE ${USER_SCHEMA}
      UNION ALL SELECT ${RELATION}, NULL, false, c.relowner, c.relacl FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
      UNION ALL SELECT ${RELATION} || '.' || quote_ident(a.attname), NULL, false, c.relowner, a.attacl
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA} AND NOT a.attisdropped
      -- No ACL on a function means the built-in default, which includes PUBLIC.
      UNION ALL SELECT ${FUNCTION}, NULL, false, p.proowner,
                       coalesce(p.proacl, acldefault('f', p.proowner))
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${USER_SCHEMA}
      UNION ALL SELECT format('%I.%I', n.nspname, t.typname), NULL, true, t.typowner, t.typacl
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE ${USER_SCHEMA}
    )
    SELECT o.object, o.schema, o.type, g.privilege_type AS privilege,
           coalesce(r.rolname::text, 'PUBLIC') AS grantee, g.grantee = o.owner AS own,
           g.is_grantable AS grantable
    FROM acls o CROSS JOIN LATERAL aclexplode(o.acl) g
    LEFT JOIN pg_roles r ON r.oid = g.grantee`,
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
  // Of the built-ins the bootstrap takes from everyone, what it has to give back: without it the
  // queue's upkeep, a migration or the tree lock fails, and nothing at start-up says so.
  lostBuiltins: `
    SELECT w.role, w.name FROM unnest($1::text[], $2::text[]) AS w(role, name)
    JOIN pg_roles r ON r.rolname = w.role
    WHERE NOT has_function_privilege(r.oid, ('pg_catalog.' || w.name)::regprocedure, 'EXECUTE')`,
  // What the application roles can actually do, object by object.
  held: `
    WITH roles AS (${APP_ROLE_OIDS}),
    relations AS (
      SELECT c.oid, c.relkind, n.nspname::text AS schema, ${RELATION} AS key
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
    )
    SELECT quote_ident(n.nspname) AS object, n.nspname::text AS schema, r.role,
           p.name AS privilege, NULL::text[] AS columns
      FROM roles r CROSS JOIN pg_namespace n CROSS JOIN (VALUES ('USAGE'), ('CREATE')) p(name)
      WHERE ${USER_SCHEMA} AND has_schema_privilege(r.oid, n.oid, p.name)
    UNION ALL
    SELECT c.key, c.schema, r.role, p.name,
           CASE WHEN has_table_privilege(r.oid, c.oid, p.name) THEN NULL ELSE
             ARRAY(SELECT quote_ident(a.attname) FROM pg_attribute a
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege(r.oid, c.oid, a.attnum, p.name)) END
      FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) p(name)
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_any_column_privilege(r.oid, c.oid, p.name)
    UNION ALL
    SELECT c.key, c.schema, r.role, 'DELETE', NULL FROM roles r CROSS JOIN relations c
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND has_table_privilege(r.oid, c.oid, 'DELETE')
    UNION ALL
    SELECT c.key, c.schema, r.role, p.name, NULL FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) p(name)
      -- CASE: the planner must not ask a sequence question about a table.
      WHERE CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, p.name) ELSE false END
    UNION ALL
    SELECT ${FUNCTION}, n.nspname::text, r.role, 'EXECUTE', NULL
      FROM roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE ${USER_SCHEMA} AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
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
  // the parent, under the parent's policies only. Either kind across schemas splits a table from
  // the rules of its parent: a library's schema has other ones.
  inherited: `
    SELECT ${RELATION} AS key, parent.relnamespace <> c.relnamespace AS "acrossSchemas"
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class parent ON parent.oid = i.inhparent
    WHERE ${USER_SCHEMA} AND c.relkind IN ('r', 'p', 'f')
      AND (parent.relkind = 'r' OR parent.relnamespace <> c.relnamespace)`,
  // Outside any schema: each runs code or moves rows where row-level security does not apply.
  eventTriggers: `SELECT evtname::text AS name FROM pg_event_trigger`,
  foreignDataWrappers: `SELECT fdwname::text AS name FROM pg_foreign_data_wrapper`,
  foreignServers: `SELECT srvname::text AS name FROM pg_foreign_server`,
  publications: `SELECT pubname::text AS name FROM pg_publication`,
  subscriptions: `SELECT subname::text AS name FROM pg_subscription WHERE subdbid = ${CURRENT_DATABASE}`,
};

/**
 * The tenant policy expression, and the only default `tenant_id` may have, as this server prints them: a throwaway table in the same database,
 * with the same `search_path`, so nothing about PostgreSQL's formatting is assumed.
 */
async function canonicalExpressions(
  client: CatalogClient,
): Promise<{ canonical: string; canonicalDefault: string }> {
  const setting = `nullif(current_setting('app.tenant_id', true), '')::uuid`;
  const expression = `tenant_id = (SELECT ${setting})`;
  await client.query(
    `CREATE TEMPORARY TABLE leak_gate_reference (tenant_id uuid DEFAULT ${setting})`,
  );
  await client.query(
    `CREATE POLICY reference ON leak_gate_reference USING (${expression}) WITH CHECK (${expression})`,
  );
  const { rows } = await client.query(
    `SELECT pg_get_expr(polqual, polrelid) AS canonical,
            (SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef WHERE adrelid = polrelid)
              AS "canonicalDefault"
     FROM pg_policy
     WHERE polrelid = 'pg_temp.leak_gate_reference'::regclass`,
  );
  const [row] = rows as { canonical: string | null; canonicalDefault: string | null }[];
  if (!row?.canonical || !row.canonicalDefault) {
    throw new Error('Leak gate: the reference expressions could not be read back');
  }
  return { canonical: row.canonical, canonicalDefault: row.canonicalDefault };
}

/** Each role and the built-in it must be able to execute (infra/compose/initdb). */
const NEEDED_BUILTINS: readonly (readonly [role: string, name: string])[] = [
  // The queue library's own locks.
  ['app_queue', 'pg_advisory_xact_lock(bigint)'],
  ['app_queue', 'pg_try_advisory_xact_lock(bigint)'],
  // The migration runner's lock, and the one app.try_lock_tenant_topic takes with these rights.
  ['app_owner', 'pg_advisory_lock(bigint)'],
  ['app_owner', 'pg_try_advisory_xact_lock(bigint)'],
];

async function readCatalog(client: CatalogClient) {
  const read = async <T>(query: string, values?: unknown[]): Promise<T[]> =>
    (await client.query(query, values)).rows as T[];
  const applicationRoles = [[...APPLICATION_ROLES]];
  const knownRoles = [[...KNOWN_ROLES]];
  const names = (query: string) => read<{ name: string }>(query);
  return {
    ...(await canonicalExpressions(client)),
    roles: await read<Role>(QUERIES.roles, knownRoles),
    memberships: await read<{ member: string; role: string }>(QUERIES.memberships, knownRoles),
    unknownRoles: await read<{ role: string; why: string[] }>(QUERIES.unknownRoles, knownRoles),
    schemas: await read<Schema>(QUERIES.schemas),
    relations: await read<Relation>(QUERIES.relations),
    policies: await read<Policy>(QUERIES.policies),
    policyCode: await read<PolicyCode>(QUERIES.policyCode),
    indexes: await read<Index>(QUERIES.indexes),
    foreignKeys: await read<ForeignKey>(QUERIES.foreignKeys),
    functions: await read<Routine>(QUERIES.functions),
    types: await read<{ schema: string; key: string; owner: string }>(QUERIES.types),
    viewSources: await read<{ key: string; schema: string; source: string }>(QUERIES.viewSources),
    triggers: await read<Trigger>(QUERIES.triggers),
    rules: await read<{ key: string }>(QUERIES.rules),
    grants: await read<Grant>(QUERIES.grants),
    forbidden: await read<{ role: string; privilege: string; object: string }>(
      QUERIES.forbidden,
      applicationRoles,
    ),
    held: await read<Held>(QUERIES.held, applicationRoles),
    lostBuiltins: await read<{ role: string; name: string }>(QUERIES.lostBuiltins, [
      NEEDED_BUILTINS.map(([role]) => role),
      NEEDED_BUILTINS.map(([, name]) => name),
    ]),
    defaults: await read<{ entry: string }>(QUERIES.defaults),
    extensions: await names(QUERIES.extensions),
    extensionFunctions: await read<{ key: string; extension: string; role: string }>(
      QUERIES.extensionFunctions,
      applicationRoles,
    ),
    languages: await names(QUERIES.languages),
    inherited: await read<{ key: string; acrossSchemas: boolean }>(QUERIES.inherited),
    eventTriggers: await names(QUERIES.eventTriggers),
    foreignDataWrappers: await names(QUERIES.foreignDataWrappers),
    foreignServers: await names(QUERIES.foreignServers),
    publications: await names(QUERIES.publications),
    subscriptions: await names(QUERIES.subscriptions),
  };
}

export type Catalog = Awaited<ReturnType<typeof readCatalog>>;

/** One consistent view of the catalog; the reference table is rolled back with it. */
export async function snapshot(
  client: CatalogClient,
): Promise<{ database: string; catalog: Catalog }> {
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
