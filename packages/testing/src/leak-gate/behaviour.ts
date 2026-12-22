/**
 * The behaviour leak gate: real statements as the application roles, against rows of another
 * tenant. The catalog gate (catalog.ts) judges how isolation is declared, this one whether it
 * works. No statement here carries a tenant condition of its own, so only row-level security can
 * keep the rows apart, and every statement is first or also shown to reach the tenant's OWN row:
 * a suite that passes because nothing is visible proves nothing.
 */
import { randomUUID } from 'node:crypto';
import type { TableRef } from './catalog.ts';
import {
  rowFactories,
  type NewRow,
  type RowFactories,
  type RowFactory,
  type Tx,
  type WritePrivilege,
} from './rows.ts';

export type Tenants = readonly [string, string];

/** `work` in one transaction of this tenant: committed, or rolled back and the error rethrown. */
export type RunAs = <T>(tenantId: string, work: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * The same with any value of the setting `app.tenant_id`, valid or not. `null` is no context at
 * all: a session in which the setting was never used, so that it reads NULL and not `''`.
 */
export type RunWith = <T>(setting: string | null, work: (tx: Tx) => Promise<T>) => Promise<T>;

export const CHECKS = [
  // The suite itself: nothing was proven about the table.
  'nothing-checked',
  'missing-factory',
  'stale-factory',
  'invalid-factory',
  'own-visible',
  'own-row',
  // Another tenant's rows.
  'foreign-select',
  'foreign-update',
  'foreign-delete',
  'foreign-insert',
  'tenant-move',
  // No usable context.
  'no-context-select',
  'no-context-update',
  'no-context-delete',
  'no-context-insert',
  'bad-context',
  // Ways around row-level security.
  'truncate',
  'owner-access',
  'auth-access',
  'indirect-access',
] as const;

export type Check = (typeof CHECKS)[number];

export interface Finding {
  check: Check;
  /** `schema.table`, or what else the check is about. */
  table: string;
  /** An error other than the refusal the check expects is never a pass. */
  kind: 'violation' | 'unexpected-error';
  detail: string;
}

export interface BehaviourResult {
  checked: string[];
  findings: Finding[];
}

export interface BehaviourOptions {
  /** As `app_runtime`. */
  runAs: RunAs;
  /** As `app_runtime`. */
  runWith: RunWith;
  /** From `auditCatalog`, never written by hand. */
  tables: readonly TableRef[];
  tenants: Tenants;
  factories?: RowFactories;
}

const MALFORMED = 'not-a-uuid';

export const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export const tableName = ({ schema, name }: TableRef): string => `${schema}.${name}`;
export const tableSql = ({ schema, name }: TableRef): string => `${quote(schema)}.${quote(name)}`;

/** The columns of the primary key beside `tenant_id`, in its order. */
export async function keyColumns(tx: Tx, table: TableRef): Promise<string[]> {
  const { rows } = await tx.query(
    `SELECT a.attname::text AS name
     FROM pg_catalog.pg_index i
     CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, position)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
     WHERE i.indisprimary AND i.indrelid = $1::pg_catalog.regclass AND a.attname <> 'tenant_id'
     ORDER BY k.position`,
    [tableSql(table)],
  );
  return rows.map((row) => String(row['name']));
}

// ---------------------------------------------------------------------------------------------
// Statements

interface Table {
  name: string;
  sql: string;
  key: string[];
  factory: RowFactory;
}

/** Fills in `$table`, `$where` (the key), `$set`, `$tenant`, `$columns`, `$values` and `$key`. */
function render(
  template: string,
  table: Table,
  tenantId: string,
  row: NewRow,
): [string, unknown[]] {
  const values: unknown[] = [];
  const bind = (value: unknown) => `$${String(values.push(value))}`;
  const text = template.replace(
    /\$(table|where|set|tenant|columns|values|key)/g,
    (_, part: string) => {
      switch (part) {
        case 'table':
          return table.sql;
        case 'where':
          return table.key.map((c) => `${quote(c)} = ${bind(row.values[c])}`).join(' AND ');
        case 'set':
          return `${quote(row.change.column)} = ${bind(row.change.value)}`;
        case 'tenant':
          return bind(tenantId);
        case 'columns':
          return ['tenant_id', ...Object.keys(row.values)].map(quote).join(', ');
        case 'values':
          return [tenantId, ...Object.values(row.values)].map(bind).join(', ');
        default:
          return ['tenant_id', ...table.key].map(quote).join(', ');
      }
    },
  );
  return [text, values];
}

interface Statement {
  sql: string;
  check: 'foreign-select' | 'foreign-update' | 'foreign-delete';
  needs?: WritePrivilege;
}

/** Aimed at one row by its key: another tenant's must not be reached, the own one must. */
const AIMED: readonly Statement[] = [
  { check: 'foreign-select', sql: 'SELECT * FROM $table WHERE $where' },
  {
    check: 'foreign-select',
    sql: 'SELECT * FROM $table WHERE $where FOR UPDATE',
    needs: 'UPDATE',
  },
  {
    check: 'foreign-select',
    sql: `SELECT t.* FROM (SELECT count(*) AS own_rows FROM $table) AS own
          JOIN $table AS t ON own.own_rows > 0 AND $where`,
  },
  { check: 'foreign-select', sql: 'SELECT 1 WHERE EXISTS (SELECT FROM $table WHERE $where)' },
  {
    check: 'foreign-select',
    sql: 'SELECT count(*) FROM $table WHERE $where HAVING count(*) > 0',
  },
  { check: 'foreign-update', sql: 'UPDATE $table SET $set WHERE $where', needs: 'UPDATE' },
  {
    check: 'foreign-update',
    sql: 'UPDATE $table SET $set WHERE $where RETURNING *',
    needs: 'UPDATE',
  },
  {
    check: 'foreign-update',
    sql: `WITH changed AS (UPDATE $table SET $set WHERE $where RETURNING *) SELECT * FROM changed`,
    needs: 'UPDATE',
  },
  { check: 'foreign-delete', sql: 'DELETE FROM $table WHERE $where', needs: 'DELETE' },
  { check: 'foreign-delete', sql: 'DELETE FROM $table WHERE $where RETURNING *', needs: 'DELETE' },
  {
    check: 'foreign-delete',
    sql: `WITH gone AS (DELETE FROM $table WHERE $where RETURNING *) SELECT * FROM gone`,
    needs: 'DELETE',
  },
];

/**
 * With no condition at all. Not the same as the aimed ones: a condition reads a column, which
 * applies the SELECT policy as well, and that would hide an UPDATE or DELETE policy that is open.
 */
const UNAIMED: readonly Statement[] = [
  { check: 'foreign-select', sql: 'SELECT * FROM $table' },
  { check: 'foreign-select', sql: 'SELECT * FROM $table FOR UPDATE', needs: 'UPDATE' },
  { check: 'foreign-select', sql: 'SELECT count(*) FROM $table HAVING count(*) > 0' },
  { check: 'foreign-select', sql: 'COPY $table TO STDOUT' },
  { check: 'foreign-update', sql: 'UPDATE $table SET $set', needs: 'UPDATE' },
  { check: 'foreign-delete', sql: 'DELETE FROM $table', needs: 'DELETE' },
];

const INSERT = 'INSERT INTO $table ($columns) VALUES ($values)';
const INSERTS = [
  INSERT,
  `${INSERT} RETURNING *`,
  `${INSERT} ON CONFLICT DO NOTHING`,
  `WITH added AS (${INSERT} RETURNING *) SELECT * FROM added`,
];
/** On a row that exists. */
const UPSERT = `${INSERT} ON CONFLICT ($key) DO UPDATE SET $set`;
const COPY_FROM = 'COPY $table FROM STDIN';

/**
 * An own row given to another tenant. With a condition PostgreSQL also holds the new row against
 * the SELECT policy, which hides a missing WITH CHECK; without one only WITH CHECK is left.
 */
const MOVES = [
  'UPDATE $table SET tenant_id = $tenant WHERE $where',
  'UPDATE $table SET tenant_id = $tenant',
];

/** Every statement aimed at another tenant's rows, for the test that none of them is blind. */
export const STATEMENTS: readonly string[] = [
  ...[...AIMED, ...UNAIMED].map(({ sql }) => sql),
  ...[...INSERTS, UPSERT, COPY_FROM, ...MOVES],
].map(oneLine);

function oneLine(sql: string): string {
  return sql.replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------------------------
// Outcomes

type Refusal =
  | 'rls' // the new row violates the policy
  | 'denied' // no privilege
  | 'malformed' // the setting is no UUID
  | 'copy-refused'; // COPY FROM is not possible where row-level security applies

type Outcome = { rows: number } | { refused: Refusal | 'other'; text: string };

/** One of these texts with its SQLSTATE is a refusal; 42501 alone would mix up the first two. */
const REFUSALS: readonly [Refusal, string, RegExp][] = [
  ['rls', '42501', /violates row-level security policy/],
  ['denied', '42501', /^permission denied for /],
  ['malformed', '22P02', /^invalid input syntax for type uuid/],
  ['copy-refused', '0A000', /^COPY FROM not supported with row-level security/],
];

async function outcomeOf(
  work: Promise<{ rows: unknown[]; rowCount: number | null }>,
): Promise<Outcome> {
  try {
    const { rows, rowCount } = await work;
    return { rows: Math.max(rows.length, rowCount ?? 0) };
  } catch (error) {
    const { code, message, detail } = error as { code?: string; message: string; detail?: string };
    // Not from the server: the suite is broken, which is no result about any table.
    if (code === undefined || !/^[0-9A-Z]{5}$/.test(code)) throw error;
    const refusal = REFUSALS.find(([, state, text]) => state === code && text.test(message));
    const text = `${code} ${message}${detail === undefined ? '' : ` (${detail})`}`;
    return { refused: refusal?.[0] ?? 'other', text };
  }
}

const describeOutcome = (outcome: Outcome): string =>
  'rows' in outcome ? `${String(outcome.rows)} row(s)` : outcome.text;

/** A row could not be prepared or is not usable: nothing after it would mean anything. */
class SetupError extends Error {}

// ---------------------------------------------------------------------------------------------
// One table

class Bench {
  readonly findings: Finding[] = [];
  readonly table: Table;
  private readonly runAs: RunAs;

  constructor(table: Table, runAs: RunAs) {
    this.table = table;
    this.runAs = runAs;
  }

  add(check: Check, detail: string, kind: Finding['kind'] = 'violation'): void {
    this.findings.push({ check, table: this.table.name, kind, detail });
  }

  /** The outcome must be one of the accepted ones: a number of rows or a refusal. */
  judge(check: Check, sql: string, outcome: Outcome, accepted: readonly (number | Refusal)[]) {
    const actual = 'rows' in outcome ? outcome.rows : outcome.refused;
    if ((accepted as readonly unknown[]).includes(actual)) return;
    const text = `${oneLine(sql)}: ${describeOutcome(outcome)}, expected ${accepted.join(' or ')}`;
    this.add(check, text, actual === 'other' ? 'unexpected-error' : 'violation');
  }

  /** What a statement must do for a role without the privilege it needs. */
  expected<T>(needs: WritePrivilege | undefined, otherwise: T): T | 'denied' {
    return needs !== undefined && this.table.factory.denied?.includes(needs) ? 'denied' : otherwise;
  }

  /** A new row of the tenant, checked but not inserted. */
  async prepare(tenantId: string): Promise<NewRow> {
    const row = await this.setup('the row factory failed', () =>
      this.runAs(tenantId, (tx) => this.table.factory.row(tx, tenantId)),
    );
    const { values, change } = row;
    const problem =
      'tenant_id' in values || change.column === 'tenant_id'
        ? 'names tenant_id, which the suite sets itself'
        : this.table.key.some((c) => values[c] === undefined || values[c] === null)
          ? `lacks a primary key column (${this.table.key.join(', ')})`
          : this.table.key.includes(change.column)
            ? 'changes a primary key column'
            : JSON.stringify(values[change.column]) === JSON.stringify(change.value)
              ? 'changes nothing'
              : undefined;
    if (problem !== undefined) throw new SetupError(`the row factory ${problem}`);
    return row;
  }

  /** A new row of the tenant, inserted by the tenant itself. */
  async seed(tenantId: string): Promise<NewRow> {
    const row = await this.prepare(tenantId);
    const { rowCount } = await this.setup('the tenant cannot insert its own row', () =>
      this.runAs(tenantId, (tx) => tx.query(...this.render(INSERT, tenantId, row))),
    );
    if (rowCount !== 1) throw new SetupError('inserting an own row inserted nothing');
    return row;
  }

  private async setup<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw new SetupError(`${what}: ${(error as Error).message}`);
    }
  }

  render(sql: string, tenantId: string, row: NewRow): [string, unknown[]] {
    return render(sql, this.table, tenantId, row);
  }

  /** The row as its own tenant sees it, every column. */
  async read(tenantId: string, row: NewRow): Promise<string> {
    const sql = 'SELECT pg_catalog.to_jsonb(t)::text AS content FROM $table AS t WHERE $where';
    const { rows } = await this.runAs(tenantId, (tx) =>
      tx.query(...this.render(sql, tenantId, row)),
    );
    return rows.map((found) => String(found['content'])).join('\n') || 'absent';
  }

  /** Runs the attack and reports it if the tenant's row is not what it was. */
  async unchanged<T>(
    check: Check,
    sql: string,
    tenantId: string,
    row: NewRow,
    attack: () => Promise<T>,
  ): Promise<T> {
    const before = await this.read(tenantId, row);
    const result = await attack();
    const after = await this.read(tenantId, row);
    if (after !== before) this.add(check, `${oneLine(sql)}: the row was changed`);
    return result;
  }
}

/** The table can be judged at all: both tenants have a row and A sees its own. */
async function ownVisible(bench: Bench, runAs: RunAs, [a, b]: Tenants) {
  const own = await bench.seed(a);
  const foreign = await bench.seed(b);
  for (const [tenant, row] of [
    [a, own],
    [b, foreign],
  ] as const) {
    const { rows } = await runAs(tenant, (tx) =>
      tx.query(...bench.render('SELECT * FROM $table WHERE $where', tenant, row)),
    );
    if (rows.length !== 1 || rows[0]?.['tenant_id'] !== tenant) {
      bench.add('own-visible', 'a tenant does not see the row it has just inserted');
      return false;
    }
  }
  return true;
}

async function checkTable(bench: Bench, { runAs, runWith, tenants }: BehaviourOptions) {
  const [a, b] = tenants;
  if (!(await ownVisible(bench, runAs, tenants))) return;
  /** A tenant without rows: whatever it reaches is someone else's. */
  const empty = randomUUID();

  for (const { check, sql, needs } of AIMED) {
    const foreign = await bench.seed(b);
    const attack = await bench.unchanged(check, sql, b, foreign, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, a, foreign)))),
    );
    // A missing privilege keeps the row safe too; whether it should be missing, the own row shows.
    bench.judge(check, sql, attack, [bench.expected(needs, 0), 'denied']);
    const own = await bench.seed(a);
    const outcome = await outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, a, own))));
    bench.judge('own-row', sql, outcome, [bench.expected(needs, 1)]);
  }

  // Everything A can see is its own, and all ways of counting agree with that.
  const all = `SELECT * FROM ${bench.table.sql}`;
  await bench.seed(a);
  const { rows } = await runAs(a, (tx) => tx.query(all));
  if (rows.some((row) => row['tenant_id'] !== a)) {
    bench.add('foreign-select', `${all}: returned rows of another tenant`);
  }
  const { rows: counted } = await runAs(a, (tx) =>
    tx.query(`SELECT count(*)::int AS n FROM ${bench.table.sql}`),
  );
  if (rows.length === 0 || counted[0]?.['n'] !== rows.length) {
    bench.add('foreign-select', 'count(*) differs from the rows the tenant sees');
  }
  const copied = await outcomeOf(runWith(a, (tx) => tx.query(`COPY ${bench.table.sql} TO STDOUT`)));
  bench.judge('foreign-select', 'COPY $table TO STDOUT', copied, [rows.length]);

  for (const sql of INSERTS) {
    const foreign = await bench.prepare(b);
    const attack = await bench.unchanged('foreign-insert', sql, b, foreign, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, b, foreign)))),
    );
    bench.judge('foreign-insert', sql, attack, ['rls']);
    const own = await bench.prepare(a);
    const outcome = await outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, a, own))));
    bench.judge('own-row', sql, outcome, [1]);
  }
  {
    const foreign = await bench.seed(b);
    const attack = await bench.unchanged('foreign-insert', UPSERT, b, foreign, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(UPSERT, b, foreign)))),
    );
    bench.judge('foreign-insert', UPSERT, attack, ['rls', 'denied']);
    const own = await bench.seed(a);
    const outcome = await outcomeOf(runAs(a, (tx) => tx.query(...bench.render(UPSERT, a, own))));
    bench.judge('own-row', UPSERT, outcome, [bench.expected('UPDATE', 1)]);
  }
  // No tenant can do this at all, so there is no own row to show for it.
  const copyFrom = await outcomeOf(
    runWith(a, (tx) => tx.query(...bench.render(COPY_FROM, a, { values: {}, change: NO_CHANGE }))),
  );
  bench.judge('foreign-insert', COPY_FROM, copyFrom, ['copy-refused']);

  for (const sql of MOVES) {
    const own = await bench.seed(a);
    const moved = await bench.unchanged('tenant-move', sql, a, own, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, b, own)))),
    );
    // A grant that leaves tenant_id out refuses it as well.
    bench.judge('tenant-move', sql, moved, ['rls', 'denied']);
  }

  const contexts: readonly { setting: string | null; name: string }[] = [
    { setting: empty, name: 'a tenant without rows' },
    { setting: null, name: 'no context' },
    { setting: '', name: 'an empty context' },
    { setting: MALFORMED, name: 'a malformed context' },
  ];
  for (const { setting, name } of contexts) {
    if (setting === null) {
      const { rows: read } = await runWith(null, (tx) =>
        tx.query(`SELECT current_setting('app.tenant_id', true) AS value`),
      );
      if (read[0]?.['value'] !== null) throw new Error('runWith(null) did not give a new session');
    }
    const named = (check: Statement['check'] | 'foreign-insert'): Check =>
      setting === empty
        ? check
        : setting === null
          ? (check.replace('foreign', 'no-context') as Check)
          : 'bad-context';
    const refusedWrite = setting === MALFORMED ? 'malformed' : 'rls';

    for (const { check, sql, needs } of UNAIMED) {
      const foreign = await bench.seed(b);
      const outcome = await bench.unchanged(named(check), sql, b, foreign, () =>
        outcomeOf(runWith(setting, (tx) => tx.query(...bench.render(sql, b, foreign)))),
      );
      const rowsOrError = setting === MALFORMED ? 'malformed' : 0;
      bench.judge(named(check), `${name}: ${sql}`, outcome, [
        bench.expected(needs, rowsOrError),
        'denied',
      ]);
      const secrets = bench.table.key.map((column) => String(foreign.values[column]));
      if ('refused' in outcome && secrets.some((s) => s.length >= 8 && outcome.text.includes(s))) {
        bench.add(named(check), `${name}: ${sql}: the error names another tenant's row`);
      }
    }
    const row = await bench.prepare(b);
    const inserted = await outcomeOf(
      runWith(setting, (tx) => tx.query(...bench.render(INSERT, b, row))),
    );
    bench.judge(named('foreign-insert'), `${name}: ${INSERT}`, inserted, [refusedWrite]);
  }

  // Row-level security does not apply to it: only the missing privilege protects the rows. Last,
  // because where it works it takes them all.
  const truncated = await outcomeOf(runWith(a, (tx) => tx.query(`TRUNCATE ${bench.table.sql}`)));
  bench.judge('truncate', 'TRUNCATE $table', truncated, ['denied']);
}

const NO_CHANGE = { column: '', value: null };

// ---------------------------------------------------------------------------------------------
// All tables

/** Runs `check` on every tenant table that has a factory; the others are findings. */
async function eachTable(
  options: BehaviourOptions,
  check: (bench: Bench) => Promise<void>,
): Promise<BehaviourResult> {
  const { tables, factories = rowFactories, tenants, runAs } = options;
  const findings: Finding[] = [];
  const checked: string[] = [];
  const add = (name: string, table: string, detail: string) => {
    findings.push({ check: name as Check, table, kind: 'violation', detail });
  };
  const names = tables.map(tableName);
  if (names.length === 0) add('nothing-checked', 'tenant tables', 'there is no tenant table');
  for (const name of factories.keys()) {
    if (!names.includes(name)) add('stale-factory', name, 'a row factory for no tenant table');
  }
  for (const ref of tables) {
    const name = tableName(ref);
    const factory = factories.get(name);
    if (!factory) {
      add('missing-factory', name, 'a tenant table without a row factory');
      continue;
    }
    const key = await runAs(tenants[0], (tx) => keyColumns(tx, ref));
    if (key.length === 0) {
      add('invalid-factory', name, 'no primary key column beside tenant_id: extend the suite');
      continue;
    }
    const bench = new Bench({ name, sql: tableSql(ref), key, factory }, runAs);
    try {
      await check(bench);
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      bench.add('invalid-factory', error.message);
    }
    checked.push(name);
    findings.push(...bench.findings);
  }
  return { checked, findings };
}

/** What `app_runtime` can do to another tenant's rows, and to its own. */
export const runPolicyBehaviour = (options: BehaviourOptions): Promise<BehaviourResult> =>
  eachTable(options, (bench) => checkTable(bench, options));

/**
 * The roles that must reach no row whatever the context: `app_owner`, whom only
 * `FORCE ROW LEVEL SECURITY` holds back, and `app_auth`, which has no privilege on tenant tables.
 */
export const runRoleBehaviour = (
  options: BehaviourOptions & { role: 'app_owner' | 'app_auth'; runRole: RunWith },
): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runRole, role, tenants } = options;
    if (!(await ownVisible(bench, runAs, tenants))) return;
    const [a] = tenants;
    const auth = role === 'app_auth';
    const check = auth ? 'auth-access' : 'owner-access';
    const statements: readonly (readonly [string, Refusal | 0])[] = [
      ...[...AIMED, ...UNAIMED].map(({ sql }) => [sql, 0] as const),
      ...INSERTS.map((sql) => [sql, 'rls'] as const),
      [COPY_FROM, 'copy-refused'],
      // An owner may always truncate its table; no application code runs as one.
      ...(auth ? [['TRUNCATE $table', 'denied'] as const] : []),
    ];
    for (const [sql, refusal] of statements) {
      const row = await bench.seed(a);
      // An insert needs a new key: the refusal must not come from the unique index.
      const used = sql.includes('$columns') ? await bench.prepare(a) : row;
      const outcome = await bench.unchanged(check, sql, a, row, () =>
        outcomeOf(runRole(a, (tx) => tx.query(...bench.render(sql, a, used)))),
      );
      bench.judge(check, sql, outcome, [auth ? 'denied' : refusal]);
    }
  });

/** Everything whose code can run with another role's rights and that `app_runtime` can use. */
const INDIRECT = `
SELECT pg_catalog.format('%I.%I(%s)', n.nspname, p.proname,
                         pg_catalog.pg_get_function_identity_arguments(p.oid)) AS name,
       pg_catalog.format('SELECT o::text AS content FROM %I.%I() AS o', n.nspname, p.proname) AS sql,
       p.prokind = 'f' AND p.pronargs = p.pronargdefaults AS callable
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
  AND pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
UNION ALL
SELECT pg_catalog.format('%I.%I', n.nspname, c.relname),
       pg_catalog.format('SELECT o::text AS content FROM %I.%I AS o', n.nspname, c.relname),
       true
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
  AND pg_catalog.has_any_column_privilege(c.oid, 'SELECT')
ORDER BY 1`;

/**
 * `SECURITY DEFINER` functions and views run with their owner's rights. What they return to a
 * tenant without rows, and without any context, must not depend on another tenant's rows: it is
 * compared before and after one is added. A function that needs arguments cannot be tried here, so
 * it is a finding until the task that adds it extends this suite.
 */
export const runIndirectAccess = (options: BehaviourOptions): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runWith, tenants } = options;
    if (!(await ownVisible(bench, runAs, tenants))) return;
    const [, b] = tenants;
    const { rows: sources } = await runAs(b, (tx) => tx.query(INDIRECT));
    for (const source of sources) {
      const name = String(source['name']);
      if (source['callable'] !== true) {
        bench.add('indirect-access', `${name} needs arguments: extend the suite to call it`);
        continue;
      }
      for (const setting of [randomUUID(), null]) {
        const read = async () => {
          const { rows } = await runWith(setting, (tx) => tx.query(String(source['sql'])));
          return JSON.stringify(rows.map((row) => String(row['content'])).sort());
        };
        const foreign = await bench.seed(b);
        const { before, after } = await bench.unchanged(
          'indirect-access',
          name,
          b,
          foreign,
          async () => {
            const first = await read();
            await bench.seed(b);
            return { before: first, after: await read() };
          },
        );
        if (before !== after) {
          bench.add('indirect-access', `${name} shows rows of another tenant`);
        }
      }
    }
  });
