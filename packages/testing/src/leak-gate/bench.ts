/**
 * What the parts of the behaviour leak gate share: the tables, the statements' templates, what an
 * outcome means, and the rows of the two tenants.
 */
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
  // An own statement that reaches or reveals them on the side.
  'side-effect',
  'shared-key',
  'foreign-reference',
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
  /**
   * As `app_runtime`: every statement with a valid tenant except COPY and TRUNCATE. This is where
   * the application's own path, `withTenantTx`, is put to the test.
   */
  runAs: RunAs;
  /** As `app_runtime`, straight to the database: the second line of defence on its own. */
  runWith: RunWith;
  /** As `app_runtime`, without a context, on a session that has served tenants before. */
  runUnset: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
  /** Turns the enforcement of every foreign key in this scratch database on or off. */
  enforceForeignKeys: (on: boolean) => Promise<void>;
  /** Every one from `auditCatalog`, never written by hand. */
  tables: readonly TableRef[];
  /**
   * Each is tried against the other. The first must sort before the second, so that a policy that
   * compares with `<=` or `>=` is open in one direction.
   */
  tenants: Tenants;
  factories?: RowFactories;
  /** Judge this table alone; the others only provide rows. */
  only?: string;
}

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

export interface Table {
  name: string;
  sql: string;
  key: string[];
  factory: RowFactory;
}

export const INSERT = 'INSERT INTO $table ($columns) VALUES ($values)';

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

// ---------------------------------------------------------------------------------------------
// Outcomes

export function oneLine(sql: string): string {
  return sql.replace(/\s+/g, ' ');
}

export type Refusal =
  | 'rls' // the new row violates the policy
  | 'target' // MERGE met a row that the policy does not let it change
  | 'denied' // no privilege
  | 'malformed' // the setting is no UUID
  | 'reference' // a foreign key does not find the row
  | 'copy-refused'; // COPY FROM is not possible where row-level security applies

export type Outcome = { rows: number } | { refused: Refusal | 'other'; text: string };

/** One of these texts with its SQLSTATE is a refusal; 42501 alone would mix up the first three. */
const REFUSALS: readonly [Refusal, string, RegExp][] = [
  ['rls', '42501', /^new row violates row-level security policy/],
  ['target', '42501', /^target row violates row-level security policy/],
  ['denied', '42501', /^permission denied for /],
  ['malformed', '22P02', /^invalid input syntax for type uuid/],
  ['reference', '23503', /violates (foreign key|RESTRICT setting of foreign key) constraint/],
  ['copy-refused', '0A000', /^COPY FROM not supported with row-level security/],
];

export async function outcomeOf(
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

export const describeOutcome = (outcome: Outcome): string =>
  'rows' in outcome ? `${String(outcome.rows)} row(s)` : outcome.text;

/** A row could not be prepared or is not usable: nothing after it would mean anything. */
export class SetupError extends Error {}

// ---------------------------------------------------------------------------------------------
// One table

async function setup<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new SetupError(`${what}: ${(error as Error).message}`);
  }
}

export class Bench {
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
  prepare(tenantId: string): Promise<NewRow> {
    return this.runAs(tenantId, (tx) => this.made(tx, tenantId));
  }

  /** A new row of the tenant, inserted by the tenant itself. */
  seed(tenantId: string): Promise<NewRow> {
    return this.runAs(tenantId, async (tx) => {
      const row = await this.made(tx, tenantId);
      const { rowCount } = await setup('the tenant cannot insert its own row', () =>
        tx.query(...this.render(INSERT, tenantId, row)),
      );
      if (rowCount !== 1) throw new SetupError('inserting an own row inserted nothing');
      return row;
    });
  }

  private async made(tx: Tx, tenantId: string): Promise<NewRow> {
    const row = await setup('the row factory failed', () => this.table.factory.row(tx, tenantId));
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

  render(sql: string, tenantId: string, row: NewRow): [string, unknown[]] {
    return render(sql, this.table, tenantId, row);
  }

  /**
   * Everything the tenant has in the table, every column. The condition is the reader's own: this
   * watches the rows, it is not one of the statements under test.
   */
  private async contents(tenantId: string): Promise<string> {
    const { rows } = await this.runAs(tenantId, (tx) =>
      tx.query(
        `SELECT count(*) || ' ' || coalesce(md5(string_agg(r, ',' ORDER BY r)), '') AS contents
         FROM (SELECT pg_catalog.to_jsonb(t)::text AS r FROM ${this.table.sql} AS t
               WHERE tenant_id = $1) AS all_rows`,
        [tenantId],
      ),
    );
    return String(rows[0]?.['contents']);
  }

  /** Runs `work` and reports it if any row of the tenant was added, changed or removed. */
  async unchanged<T>(
    check: Check,
    sql: string,
    tenantId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const before = await this.contents(tenantId);
    const result = await work();
    const after = await this.contents(tenantId);
    if (after !== before) this.add(check, `${oneLine(sql)}: rows of another tenant were changed`);
    return result;
  }
}

export /** The table can be judged at all: both tenants have a row and A sees its own. */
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

// ---------------------------------------------------------------------------------------------
// All tables

async function openTable(
  ref: TableRef,
  factory: RowFactory,
  { runAs, tenants }: BehaviourOptions,
): Promise<Bench> {
  const key = await runAs(tenants[0], (tx) => keyColumns(tx, ref));
  return new Bench({ name: tableName(ref), sql: tableSql(ref), key, factory }, runAs);
}

/**
 * Gives both tenants a row in every table that has a factory: a policy can depend on the rows of
 * another table. Returns why it could not, by table.
 */
export async function populate(options: BehaviourOptions): Promise<Map<string, string>> {
  const { tables, tenants, factories = rowFactories } = options;
  const problems = new Map<string, string>();
  for (const ref of tables) {
    const name = tableName(ref);
    const factory = factories.get(name);
    if (!factory) continue;
    const bench = await openTable(ref, factory, options);
    try {
      for (const tenant of tenants) await bench.seed(tenant);
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      problems.set(name, error.message);
    }
  }
  return problems;
}

/** Runs `check` on every tenant table that has a factory; the others are findings. */
export async function eachTable(
  options: BehaviourOptions,
  check: (bench: Bench) => Promise<void>,
): Promise<BehaviourResult> {
  const { tables, factories = rowFactories, tenants, only } = options;
  if (tenants[0] >= tenants[1]) throw new Error('the first tenant must sort before the second');
  const findings: Finding[] = [];
  const checked: string[] = [];
  const add = (name: Check, table: string, detail: string) => {
    findings.push({ check: name, table, kind: 'violation', detail });
  };
  const names = tables.map(tableName);
  const judged = tables.filter((ref) => only === undefined || tableName(ref) === only);
  if (judged.length === 0) add('nothing-checked', 'tenant tables', 'there is no tenant table');
  for (const name of factories.keys()) {
    if (!names.includes(name)) add('stale-factory', name, 'a row factory for no tenant table');
  }
  await options.enforceForeignKeys(false);
  // Those of the tables to judge come up again below.
  for (const [name, problem] of await populate(options)) {
    if (!judged.some((ref) => tableName(ref) === name)) add('invalid-factory', name, problem);
  }
  for (const ref of judged) {
    const name = tableName(ref);
    const factory = factories.get(name);
    if (!factory) {
      add('missing-factory', name, 'a tenant table without a row factory');
      continue;
    }
    const bench = await openTable(ref, factory, options);
    if (bench.table.key.length === 0) {
      add('invalid-factory', name, 'no primary key column beside tenant_id: extend the suite');
      continue;
    }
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
