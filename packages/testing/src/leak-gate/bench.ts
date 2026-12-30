/**
 * What the parts of the behaviour leak gate share: the tables, the statements' templates, what an
 * outcome means, and the rows of the two tenants.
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
  // A table of no tenant: what a tenant sees of it, and that it changes nothing.
  'global-access',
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

/** One statement that was tried and judged: what the gate can be shown to have done. */
export interface Probe {
  /** `schema.table` under test. */
  table: string;
  check: Check;
  /** The statement, with what tells it apart from the same one tried otherwise. */
  statement: string;
  /** Which of the two tenants did it, where both are tried against each other. */
  as?: 'A' | 'B';
}

export interface BehaviourOptions {
  /**
   * As `app_runtime`: every statement with a valid tenant except COPY and TRUNCATE. This is where
   * the application's own path, `withTenantTx`, is put to the test.
   */
  runAs: RunAs;
  /**
   * A transaction of this tenant of whoever writes a table that the application may not insert
   * into (a factory that denies `INSERT`): it makes the rows that the statements are tried on.
   */
  runOperator: RunAs;
  /** As `app_runtime`, straight to the database: the second line of defence on its own. */
  runWith: RunWith;
  /** As `app_runtime`, without a context, on a session that has served tenants before. */
  runUnset: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
  /** As `app_auth`: each statement on its own, for rows that only it may write. */
  auth: Tx;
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
  /**
   * Both tenants already have a row in every table that has a factory, so none is made here. For a
   * run that judges one table: making rows in all of them would cost more with every table.
   */
  populated?: boolean;
  /** Told of every statement that is judged. */
  onProbe?: (probe: Probe) => void;
}

export const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

type Named = Pick<TableRef, 'schema' | 'name'>;
export const tableName = ({ schema, name }: Named): string => `${schema}.${name}`;
export const tableSql = ({ schema, name }: Named): string => `${quote(schema)}.${quote(name)}`;

/** The columns of the primary key beside the one that says whose the row is, in its order. */
export async function keyColumns(tx: Tx, table: TableRef): Promise<string[]> {
  const { rows } = await tx.query(
    `SELECT a.attname::text AS name
     FROM pg_catalog.pg_index i
     CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, position)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
     WHERE i.indisprimary AND i.indrelid = $1::pg_catalog.regclass AND a.attname <> $2
     ORDER BY k.position`,
    [tableSql(table), table.tenantColumn],
  );
  return rows.map((row) => String(row['name']));
}

// ---------------------------------------------------------------------------------------------
// Statements

export interface Table {
  name: string;
  sql: string;
  /** Says whose the row is. */
  tenant: string;
  /** Beside it. Empty for the tenant root, of which a tenant has one row and no other. */
  key: string[];
  factory: RowFactory;
  /** What app_auth may do, as the allowlist says. */
  auth: readonly string[];
}

/** A row and the tenant it is for. */
export interface Row extends NewRow {
  owner: string;
}

export const INSERT = 'INSERT INTO $table ($columns) VALUES ($values)';

/**
 * Fills in `$table`, `$where` (the key), `$set`, `$owner` (the column that says whose the row is),
 * `$tenant`, `$columns`, `$values` and `$key`.
 */
function render(template: string, table: Table, tenantId: string, row: Row): [string, unknown[]] {
  const values: unknown[] = [];
  const bind = (value: unknown) => `$${String(values.push(value))}`;
  const text = template.replace(
    /\$(table|where|set|owner|tenant|columns|values|key)/g,
    (_, part: string) => {
      switch (part) {
        case 'table':
          return table.sql;
        case 'where':
          if (table.key.length === 0) return `${quote(table.tenant)} = ${bind(row.owner)}`;
          return table.key.map((c) => `${quote(c)} = ${bind(row.values[c])}`).join(' AND ');
        case 'owner':
          return quote(table.tenant);
        case 'set':
          return `${quote(row.change.column)} = ${bind(row.change.value)}`;
        case 'tenant':
          return bind(tenantId);
        case 'columns':
          return [table.tenant, ...Object.keys(row.values)].map(quote).join(', ');
        case 'values':
          return [tenantId, ...Object.values(row.values)].map(bind).join(', ');
        default:
          return [table.tenant, ...table.key].map(quote).join(', ');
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
  | 'duplicate' // a unique constraint knows the value
  | 'copy-refused'; // COPY FROM is not possible where row-level security applies

export type Outcome = { rows: number } | { refused: Refusal | 'other'; text: string };

/** One of these texts with its SQLSTATE is a refusal; 42501 alone would mix up the first three. */
const REFUSALS: readonly [Refusal, string, RegExp][] = [
  ['rls', '42501', /^new row violates row-level security policy/],
  ['target', '42501', /^target row violates row-level security policy/],
  ['denied', '42501', /^permission denied for /],
  ['malformed', '22P02', /^invalid input syntax for type uuid/],
  ['reference', '23503', /violates (foreign key|RESTRICT setting of foreign key) constraint/],
  ['duplicate', '23505', /^duplicate key value violates unique constraint/],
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
  /** The tenant that is attacking, where both do. */
  side: Probe['as'];
  private readonly runAs: RunAs;
  private readonly runOperator: RunAs;
  private readonly auth: Tx;
  private readonly onProbe: BehaviourOptions['onProbe'];

  constructor(
    table: Table,
    options: Pick<BehaviourOptions, 'runAs' | 'runOperator' | 'auth' | 'onProbe'>,
  ) {
    this.table = table;
    this.runAs = options.runAs;
    this.runOperator = options.runOperator;
    this.auth = options.auth;
    this.onProbe = options.onProbe;
  }

  /** Records that a statement was tried; `judge` does so itself. */
  probe(check: Check, sql: string): void {
    const { side: as } = this;
    this.onProbe?.({
      table: this.table.name,
      check,
      statement: oneLine(sql),
      ...(as !== undefined && { as }),
    });
  }

  /**
   * A tenant that can still get a new row: the tenant itself, but for the tenant root one that has
   * none yet, on the same side of the other tenant.
   */
  newcomer(tenantId: string): string {
    return this.table.key.length > 0 ? tenantId : `${tenantId.charAt(0)}${randomUUID().slice(1)}`;
  }

  add(check: Check, detail: string, kind: Finding['kind'] = 'violation'): void {
    this.findings.push({ check, table: this.table.name, kind, detail });
  }

  /** The outcome must be one of the accepted ones: a number of rows or a refusal. */
  judge(check: Check, sql: string, outcome: Outcome, accepted: readonly (number | Refusal)[]) {
    this.probe(check, sql);
    const actual = 'rows' in outcome ? outcome.rows : outcome.refused;
    if ((accepted as readonly unknown[]).includes(actual)) return;
    const text = `${oneLine(sql)}: ${describeOutcome(outcome)}, expected ${accepted.join(' or ')}`;
    this.add(check, text, actual === 'other' ? 'unexpected-error' : 'violation');
  }

  /** What a statement must do for a role without the privilege it needs. */
  expected<T>(needs: WritePrivilege | undefined, otherwise: T): T | 'denied' {
    const { denied = [] } = this.table.factory;
    // Who may not update at all cannot move a row either.
    const refused = needs !== undefined && denied.includes(needs);
    return refused || (needs === 'MOVE' && denied.includes('UPDATE')) ? 'denied' : otherwise;
  }

  /**
   * Who adds rows to the table: the application, or else the operator. What must refuse a row by
   * the table's own constraints is tried as this one, which a missing privilege does not stop.
   */
  get writer(): RunAs {
    return this.expected('INSERT', false) === 'denied' ? this.runOperator : this.runAs;
  }

  /** A new row of the tenant, checked but not inserted. */
  prepare(tenantId: string): Promise<Row> {
    return this.runAs(tenantId, (tx) => this.made(tx, tenantId));
  }

  /**
   * A new row of the tenant, inserted by the tenant itself (`writer`). Of the tenant root it has at most one:
   * where it is there already, only the key and the change of the result stand for it.
   */
  seed(tenantId: string): Promise<Row> {
    const root = this.table.key.length === 0;
    return this.writer(tenantId, async (tx) => {
      const row = await this.made(tx, tenantId);
      const { rowCount } = await setup('the tenant cannot insert its own row', () =>
        tx.query(...this.render(root ? `${INSERT} ON CONFLICT DO NOTHING` : INSERT, tenantId, row)),
      );
      if (rowCount !== 1 && !root) throw new SetupError('inserting an own row inserted nothing');
      return row;
    });
  }

  private async made(tx: Tx, tenantId: string): Promise<Row> {
    const { tenant } = this.table;
    const row = await setup('the row factory failed', () =>
      this.table.factory.row(tx, tenantId, this.auth),
    );
    const { values, change } = row;
    const problem =
      tenant in values || change.column === tenant
        ? `names ${tenant}, which the suite sets itself`
        : this.table.key.some((c) => values[c] === undefined || values[c] === null)
          ? `lacks a primary key column (${this.table.key.join(', ')})`
          : this.table.key.includes(change.column)
            ? 'changes a primary key column'
            : JSON.stringify(values[change.column]) === JSON.stringify(change.value)
              ? 'changes nothing'
              : undefined;
    if (problem !== undefined) throw new SetupError(`the row factory ${problem}`);
    return { ...row, owner: tenantId };
  }

  render(sql: string, tenantId: string, row: Row): [string, unknown[]] {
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
               WHERE ${quote(this.table.tenant)} = $1) AS all_rows`,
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
    if (rows.length !== 1 || rows[0]?.[bench.table.tenant] !== tenant) {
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
  options: BehaviourOptions,
): Promise<Bench> {
  const key = await options.runAs(options.tenants[0], (tx) => keyColumns(tx, ref));
  const { tenantColumn: tenant, auth } = ref;
  const table = { name: tableName(ref), sql: tableSql(ref), tenant, key, factory, auth };
  return new Bench(table, options);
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
  const problems = options.populated ? new Map<string, string>() : await populate(options);
  for (const [name, problem] of problems) {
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
    if (bench.table.key.length === 0 && bench.table.tenant === 'tenant_id') {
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
