/**
 * What the database catalog says after the migrations. Working on the catalog instead of on SQL
 * text means a change cannot hide behind unusual syntax.
 */
import type { ScratchDb } from '../../../packages/db/src/test-support/index.ts';

/** A `pg` client; this script declares no dependency of its own on the driver. */
type Client = Awaited<ReturnType<ScratchDb['connect']>>;

export interface Relation {
  key: string;
  oid: string;
  /** `pg_class.relkind`. */
  kind: string;
  rls: boolean;
  forceRls: boolean;
  securityInvoker: boolean;
}

export interface Column {
  key: string;
  relation: Relation;
  number: number;
  /** The SQL type name alone. */
  dataType: string;
  /** Type, collation and identity or generation: what must not change. */
  type: string;
  notNull: boolean;
  /** A value the database fills in when an insert leaves the column out. */
  hasDefault: boolean;
  /** Computed from other columns, so it can be anything for a row the old application writes. */
  generated: boolean;
}

/** A constraint, or a unique index that no constraint owns. */
export interface Restriction {
  key: string;
  relation: Relation;
  name: string;
  /** `c`heck, `u`nique, `p`rimary key, `f`oreign key, e`x`clusion; `i` for a unique index. */
  type: string;
  definition: string;
  /** Column numbers it involves; empty when it names none, 0 for an expression. */
  columns: number[];
  /** Rows holding NULL in all of those columns can never violate it. */
  nullSafe: boolean;
}

export interface Policy {
  relation: Relation;
  name: string;
  permissive: boolean;
  definition: string;
}

/** A trigger or a rule: both change what a statement of the application does. */
export interface Hook {
  kind: 'trigger' | 'rule';
  relation: Relation;
  name: string;
  /** Including whether it is enabled. */
  definition: string;
}

export interface FunctionShape {
  result: string;
  /** Names, modes and defaults, which calls depend on beyond the types. */
  arguments: string;
  definition: string;
}

export interface Snapshot {
  /** Everything compared between the two ways of building the schema. No object ids. */
  entries: Map<string, string>;
  relations: Map<string, Relation>;
  columns: Column[];
  restrictions: Restriction[];
  policies: Policy[];
  hooks: Hook[];
  /** By signature. */
  functions: Map<string, FunctionShape>;
  /** Signatures a policy, CHECK or column default calls. */
  usedFunctions: Set<string>;
  /** Which of those each table's policies call. */
  policyCalls: { relation: Relation; signature: string }[];
  /** Enum or domain name to its enum labels, or its domain constraints. */
  types: Map<string, { kind: 'enum' | 'domain'; members: string[] }>;
  /** `role privilege object`, for the application roles, however it is granted. */
  privileges: Map<string, string>;
  /** Defaults, checks and policies that call a function `app_runtime` may not execute. */
  blockedCalls: { relation: Relation; text: string }[];
}

const USER_SCHEMA = `n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'migrations')`;
const APP_ROLES = `('app_runtime', 'app_auth', 'app_queue')`;
const RELATION_KEY = `pg_catalog.format('%I.%I', n.nspname, c.relname)`;

const QUERIES = {
  schemas: `
    SELECT 'schema ' || pg_catalog.quote_ident(n.nspname) AS key, r.rolname AS owner,
           n.nspacl::text[] AS acl
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE ${USER_SCHEMA}`,
  relations: `
    SELECT ${RELATION_KEY} AS key, c.oid::text AS oid, c.relkind AS kind, r.rolname AS owner,
           c.relacl::text[] AS acl, c.relrowsecurity AS rls, c.relforcerowsecurity AS "forceRls",
           c.reloptions AS options,
           CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END AS view,
           pg_get_expr(c.relpartbound, c.oid) AS bound,
           CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END AS partition_key,
           (SELECT ROW(s.seqtypid::regtype, s.seqstart, s.seqincrement, s.seqmax, s.seqmin,
                       s.seqcache, s.seqcycle)::text
              FROM pg_sequence s WHERE s.seqrelid = c.oid) AS sequence
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE ${USER_SCHEMA} AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'c')`,
  columns: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(a.attname) AS name, a.attnum AS number,
           row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum) AS position,
           format_type(a.atttypid, a.atttypmod) AS type, a.attcollation::regcollation::text AS collation,
           a.attnotnull OR t.typnotnull AS "notNull",
           coalesce(pg_get_expr(d.adbin, d.adrelid), t.typdefault) AS default,
           a.attidentity AS identity, a.attgenerated AS generated, a.attacl::text[] AS acl
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE ${USER_SCHEMA} AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'c')
      AND a.attnum > 0 AND NOT a.attisdropped`,
  constraints: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(k.conname) AS name, k.contype AS type,
           pg_get_constraintdef(k.oid) AS definition, coalesce(k.conkey::int[], '{}') AS columns,
           pg_get_expr(k.conbin, k.conrelid) AS expression,
           coalesce((SELECT i.indnullsnotdistinct FROM pg_index i WHERE i.indexrelid = k.conindid),
                    false) AS nulls_not_distinct
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  indexes: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(x.relname) AS name,
           pg_get_indexdef(i.indexrelid) AS definition, i.indisunique AS unique,
           i.indisvalid AS valid, i.indnullsnotdistinct AS nulls_not_distinct,
           EXISTS (SELECT FROM pg_constraint k WHERE k.conindid = i.indexrelid
                   AND k.conrelid = i.indrelid) AS constrained,
           ARRAY(SELECT DISTINCT d.refobjsubid FROM pg_depend d
                 WHERE d.classid = 'pg_class'::regclass AND d.objid = i.indexrelid
                   AND d.refclassid = 'pg_class'::regclass AND d.refobjid = i.indrelid
                   AND d.refobjsubid > 0) AS columns
    FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
    JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA}`,
  functions: `
    SELECT pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS key,
           pg_get_function_result(p.oid) AS result, pg_get_function_arguments(p.oid) AS arguments,
           r.rolname AS owner, p.proacl::text[] AS acl,
           CASE WHEN p.prokind = 'a' THEN
             (SELECT g::text FROM pg_aggregate g WHERE g.aggfnoid = p.oid)
           ELSE pg_get_functiondef(p.oid) END AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles r ON r.oid = p.proowner WHERE ${USER_SCHEMA}`,
  types: `
    SELECT pg_catalog.format('%I.%I', n.nspname, t.typname) AS key, t.typtype AS kind,
           r.rolname AS owner, t.typacl::text[] AS acl, t.typnotnull AS not_null,
           t.typdefault AS default, format_type(t.typbasetype, t.typtypmod) AS base,
           ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid
                 ORDER BY e.enumsortorder) AS labels,
           ARRAY(SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k
                 WHERE k.contypid = t.oid ORDER BY 1) AS constraints
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_roles r ON r.oid = t.typowner
    WHERE ${USER_SCHEMA} AND t.typtype IN ('e', 'd', 'r')`,
  usedFunctions: `
    SELECT DISTINCT pg_catalog.format('%I.%I(%s)', n.nspname, p.proname,
                                      oidvectortypes(p.proargtypes)) AS key
    FROM pg_depend d JOIN pg_proc p ON p.oid = d.refobjid
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE d.refclassid = 'pg_proc'::regclass AND ${USER_SCHEMA}
      AND d.classid IN ('pg_attrdef'::regclass, 'pg_constraint'::regclass,
                        'pg_policy'::regclass, 'pg_type'::regclass)`,
  policyCalls: `
    SELECT ${RELATION_KEY} AS relation,
           pg_catalog.format('%I.%I(%s)', fn.nspname, f.proname,
                             oidvectortypes(f.proargtypes)) AS key
    FROM pg_depend d JOIN pg_policy y ON d.classid = 'pg_policy'::regclass AND d.objid = y.oid
    JOIN pg_class c ON c.oid = y.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_proc f ON d.refclassid = 'pg_proc'::regclass AND f.oid = d.refobjid
    JOIN pg_namespace fn ON fn.oid = f.pronamespace
    WHERE ${USER_SCHEMA}`,
  triggers: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(g.tgname) AS name,
           pg_get_triggerdef(g.oid) AS definition, g.tgenabled AS enabled
    FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA} AND NOT g.tgisinternal`,
  rules: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(w.rulename) AS name,
           pg_get_ruledef(w.oid) AS definition, w.ev_enabled AS enabled
    FROM pg_rewrite w JOIN pg_class c ON c.oid = w.ev_class
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${USER_SCHEMA} AND w.rulename <> '_RETURN'`,
  policies: `
    SELECT ${RELATION_KEY} AS relation, pg_catalog.quote_ident(p.polname) AS name,
           p.polpermissive AS permissive,
           pg_catalog.format('%s %s USING %s CHECK %s', p.polcmd,
             ARRAY(SELECT coalesce(r.rolname, 'public') FROM unnest(p.polroles) AS u(oid)
                   LEFT JOIN pg_roles r ON r.oid = u.oid ORDER BY 1),
             pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) AS definition
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`,
  defaults: `
    SELECT 'default privileges ' || r.rolname || ' ' || coalesce(n.nspname, '*') || ' ' ||
           d.defaclobjtype::text AS key, d.defaclacl::text[] AS acl
    FROM pg_default_acl d JOIN pg_roles r ON r.oid = d.defaclrole
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace`,
  extensions: `SELECT 'extension ' || extname AS key, extversion AS version FROM pg_extension`,
  privileges: `
    WITH roles AS (SELECT oid, rolname FROM pg_roles WHERE rolname IN ${APP_ROLES}),
    relations AS (
      SELECT c.oid, c.relkind, ${RELATION_KEY} AS key
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
    )
    SELECT r.rolname AS role, p.name AS privilege, 'schema ' || pg_catalog.quote_ident(n.nspname) AS object
      FROM roles r CROSS JOIN pg_namespace n CROSS JOIN (VALUES ('USAGE'), ('CREATE')) p(name)
      WHERE ${USER_SCHEMA} AND has_schema_privilege(r.oid, n.oid, p.name)
    UNION ALL
    SELECT r.rolname, p.name, c.key FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                         ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(name)
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND has_table_privilege(r.oid, c.oid, p.name)
    UNION ALL
    SELECT r.rolname, p.name, c.key || '.' || pg_catalog.quote_ident(a.attname)
      FROM roles r CROSS JOIN relations c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(name)
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_column_privilege(r.oid, c.oid, a.attnum, p.name)
    UNION ALL
    SELECT r.rolname, p.name, c.key FROM roles r CROSS JOIN relations c
      CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) p(name)
      -- CASE: the planner must not ask a sequence question about a table.
      WHERE CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(r.oid, c.oid, p.name) ELSE false END
    UNION ALL
    SELECT r.rolname, 'EXECUTE',
           pg_catalog.format('%I.%I(%s)', n.nspname, f.proname, oidvectortypes(f.proargtypes))
      FROM roles r CROSS JOIN pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
      WHERE ${USER_SCHEMA} AND has_function_privilege(r.oid, f.oid, 'EXECUTE')
    UNION ALL
    SELECT r.rolname, 'USAGE', pg_catalog.format('%I.%I', n.nspname, t.typname)
      FROM roles r CROSS JOIN pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE ${USER_SCHEMA} AND t.typtype IN ('e', 'd', 'r') AND has_type_privilege(r.oid, t.oid, 'USAGE')`,
  blockedCalls: `
    WITH calls(relation, what, function) AS (
      SELECT a.adrelid, 'default', d.refobjid FROM pg_depend d
        JOIN pg_attrdef a ON d.classid = 'pg_attrdef'::regclass AND d.objid = a.oid
        WHERE d.refclassid = 'pg_proc'::regclass
      UNION SELECT k.conrelid, 'constraint', d.refobjid FROM pg_depend d
        JOIN pg_constraint k ON d.classid = 'pg_constraint'::regclass AND d.objid = k.oid
        WHERE d.refclassid = 'pg_proc'::regclass
      UNION SELECT p.polrelid, 'policy', d.refobjid FROM pg_depend d
        JOIN pg_policy p ON d.classid = 'pg_policy'::regclass AND d.objid = p.oid
        WHERE d.refclassid = 'pg_proc'::regclass
    )
    SELECT ${RELATION_KEY} AS relation,
           pg_catalog.format('%s of %s calls %I.%I, which app_runtime may not execute',
                             k.what, ${RELATION_KEY}, fn.nspname, f.proname) AS text
    FROM calls k JOIN pg_class c ON c.oid = k.relation
    JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc f ON f.oid = k.function
    JOIN pg_namespace fn ON fn.oid = f.pronamespace
    WHERE ${USER_SCHEMA} AND NOT has_function_privilege('app_runtime', f.oid, 'EXECUTE')`,
};

type Row = Record<string, unknown>;

/** A value of a text column; the queries above decide the types. */
const text = (value: unknown): string => String(value);

/** Does this CHECK accept a row whose involved columns are all NULL? Unknown counts as no. */
async function acceptsNulls(
  client: Client,
  expression: string,
  columns: Column[],
): Promise<boolean> {
  const row = columns.map(
    (c) => `NULL::${c.dataType} AS ${c.key.slice(c.relation.key.length + 1)}`,
  );
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      `SELECT (${expression}) IS NOT FALSE AS ok FROM (SELECT ${row.join(', ')}) AS nulls`,
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

export async function takeSnapshot(client: Client): Promise<Snapshot> {
  // Every name in every definition comes out schema-qualified.
  await client.query(`SET search_path = ''`);
  const read = async (query: string) => (await client.query<Row>(query)).rows;
  const snapshot: Snapshot = {
    entries: new Map(),
    relations: new Map(),
    columns: [],
    restrictions: [],
    policies: [],
    hooks: [],
    functions: new Map(),
    usedFunctions: new Set(),
    policyCalls: [],
    types: new Map(),
    privileges: new Map(),
    blockedCalls: [],
  };
  const entry = (key: string, state: Row) => {
    const sorted = Object.entries(state).map(([name, value]) => [
      name,
      name === 'acl' && Array.isArray(value) ? [...(value as string[])].sort() : value,
    ]);
    snapshot.entries.set(key, JSON.stringify(Object.fromEntries(sorted)));
  };
  const relationOf = (key: unknown): Relation => {
    const relation = snapshot.relations.get(text(key));
    if (!relation) throw new Error(`Catalog snapshot: unknown relation ${text(key)}`);
    return relation;
  };

  for (const query of [QUERIES.schemas, QUERIES.defaults]) {
    for (const { key, ...state } of await read(query)) entry(text(key), state);
  }
  for (const { key, ...state } of await read(QUERIES.extensions)) entry(text(key), state);

  for (const { key, oid, ...state } of await read(QUERIES.relations)) {
    entry(`relation ${text(key)}`, state);
    const options = (state['options'] ?? []) as string[];
    snapshot.relations.set(text(key), {
      key: text(key),
      oid: text(oid),
      kind: text(state['kind']),
      rls: state['rls'] === true,
      forceRls: state['forceRls'] === true,
      securityInvoker: options.some((o) => /^security_invoker=(true|on|1|yes)$/i.test(o)),
    });
  }

  for (const { relation: of, name, number, ...state } of await read(QUERIES.columns)) {
    const relation = relationOf(of);
    const key = `${relation.key}.${text(name)}`;
    entry(`column ${key}`, state);
    const fallback = state['default'];
    snapshot.columns.push({
      key,
      relation,
      number: Number(number),
      dataType: text(state['type']),
      type:
        state['collation'] === '-' || state['collation'] === '"default"'
          ? text(state['type'])
          : `${text(state['type'])} collation ${text(state['collation'])}`,
      notNull: state['notNull'] === true,
      hasDefault:
        state['identity'] !== '' ||
        (state['generated'] === '' &&
          typeof fallback === 'string' &&
          !/^NULL(::|$)/.test(fallback)),
      generated: state['generated'] !== '',
    });
    // Identity and generated columns refuse or ignore values the old application may write.
    const column = snapshot.columns.at(-1);
    if (column && (state['identity'] !== '' || state['generated'] !== '')) {
      column.type += ` ${text(state['identity'])}${text(state['generated'])}`;
    }
  }

  const involved = (relation: Relation, numbers: number[]) =>
    snapshot.columns.filter((c) => c.relation === relation && numbers.includes(c.number));

  for (const row of await read(QUERIES.constraints)) {
    const relation = relationOf(row['relation']);
    const [name, type, definition] = [
      text(row['name']),
      text(row['type']),
      text(row['definition']),
    ];
    const columns = row['columns'] as number[];
    const key = `${relation.key}.${name}`;
    entry(`constraint ${key}`, { type, definition });
    const nullSafe =
      type === 'c'
        ? await acceptsNulls(client, text(row['expression']), involved(relation, columns))
        : row['nulls_not_distinct'] !== true;
    // NOT NULL constraints are judged on the column.
    if ('cupfx'.includes(type)) {
      snapshot.restrictions.push({ key, relation, name, type, definition, columns, nullSafe });
    }
  }

  for (const row of await read(QUERIES.indexes)) {
    const relation = relationOf(row['relation']);
    const [name, definition] = [text(row['name']), text(row['definition'])];
    const key = `${relation.key}.${name}`;
    entry(`index ${key}`, { definition, valid: row['valid'] });
    if (row['unique'] === true && row['constrained'] !== true) {
      snapshot.restrictions.push({
        key,
        relation,
        name,
        type: 'i',
        definition,
        columns: row['columns'] as number[],
        nullSafe: row['nulls_not_distinct'] !== true,
      });
    }
  }

  for (const [kind, query] of [
    ['trigger', QUERIES.triggers],
    ['rule', QUERIES.rules],
  ] as const) {
    for (const row of await read(query)) {
      const relation = relationOf(row['relation']);
      const name = text(row['name']);
      const definition = `${text(row['definition'])} enabled=${text(row['enabled'])}`;
      entry(`${kind} ${relation.key}.${name}`, { definition });
      snapshot.hooks.push({ kind, relation, name, definition });
    }
  }
  for (const { key, ...state } of await read(QUERIES.functions)) {
    entry(`function ${text(key)}`, state);
    snapshot.functions.set(text(key), {
      result: text(state['result']),
      arguments: text(state['arguments']),
      definition: text(state['definition']),
    });
  }
  for (const { key } of await read(QUERIES.usedFunctions)) snapshot.usedFunctions.add(text(key));
  for (const row of await read(QUERIES.policyCalls)) {
    const relation = relationOf(row['relation']);
    snapshot.policyCalls.push({ relation, signature: text(row['key']) });
  }
  for (const { key, ...state } of await read(QUERIES.types)) {
    entry(`type ${text(key)}`, state);
    if (state['kind'] === 'e') {
      snapshot.types.set(text(key), { kind: 'enum', members: state['labels'] as string[] });
    } else if (state['kind'] === 'd') {
      const members = state['constraints'] as string[];
      snapshot.types.set(text(key), { kind: 'domain', members });
    }
  }
  for (const row of await read(QUERIES.policies)) {
    const relation = relationOf(row['relation']);
    const [name, definition] = [text(row['name']), text(row['definition'])];
    const permissive = row['permissive'] === true;
    entry(`policy ${relation.key}.${name}`, { permissive, definition });
    snapshot.policies.push({ relation, name, permissive, definition });
  }
  for (const row of await read(QUERIES.privileges)) {
    const [role, privilege, object] = [
      text(row['role']),
      text(row['privilege']),
      text(row['object']),
    ];
    snapshot.privileges.set(`${role} ${privilege} ${object}`, object);
  }
  for (const row of await read(QUERIES.blockedCalls)) {
    snapshot.blockedCalls.push({ relation: relationOf(row['relation']), text: text(row['text']) });
  }
  await client.query('RESET search_path');
  return snapshot;
}
