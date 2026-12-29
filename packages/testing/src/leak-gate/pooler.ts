/**
 * Connection reuse: what one transaction leaves behind for the next one on the same server
 * connection, whoever it belongs to. It proves something only once `pg_backend_pid()` shows that
 * one connection served two tenants, so a run that never sees that fails.
 */
import type { TableRef } from './catalog.ts';
import { quote, tableName, tableSql, type Finding, type RunWith, type Tenants } from './bench.ts';
import type { Tx } from './rows.ts';

export interface PoolerOptions {
  /** Two clients of the pool, each running transactions as `app_runtime`. */
  clients: readonly [RunWith, RunWith];
  /** Tables in which both tenants have rows. */
  tables: readonly TableRef[];
  tenants: Tenants;
  attempts?: number;
}

export interface PoolerResult {
  /** The server connection that served both tenants and the transactions without a context. */
  pid: number;
  /** What each transaction on it saw, for the log. */
  steps: string[];
  findings: Finding[];
}

export class NoReuseError extends Error {
  override readonly name = 'NoReuseError';
}

class Abort extends Error {}

type End = 'commit' | 'exception' | 'sql-error';

interface Step {
  client: 0 | 1;
  /** Index into the tenants, or no context. */
  tenant: 0 | 1 | null;
  end: End;
}

/** Each kind of ending is followed by both clients without a context. */
const STEPS: readonly Step[] = [
  { client: 0, tenant: 0, end: 'commit' },
  { client: 1, tenant: 1, end: 'commit' },
  { client: 0, tenant: null, end: 'commit' },
  { client: 1, tenant: null, end: 'commit' },
  { client: 0, tenant: 0, end: 'exception' },
  { client: 0, tenant: null, end: 'commit' },
  { client: 1, tenant: null, end: 'commit' },
  { client: 1, tenant: 1, end: 'sql-error' },
  { client: 1, tenant: null, end: 'commit' },
  { client: 0, tenant: null, end: 'commit' },
];

interface Seen {
  pid: number;
  setting: string | null;
  /** The tenants whose rows were visible, by table. */
  rows: Map<string, string[]>;
}

async function look(tx: Tx, tables: readonly TableRef[]): Promise<Seen> {
  const { rows: session } = await tx.query(
    `SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS setting`,
  );
  const rows = new Map<string, string[]>();
  for (const table of tables) {
    const owner = quote(table.tenantColumn);
    const { rows: found } = await tx.query(`SELECT ${owner}::text AS t FROM ${tableSql(table)}`);
    rows.set(
      tableName(table),
      found.map((row) => String(row['t'])),
    );
  }
  return {
    pid: Number(session[0]?.['pid']),
    setting: session[0]?.['setting'] as string | null,
    rows,
  };
}

async function take(run: RunWith, setting: string | null, end: End, tables: readonly TableRef[]) {
  let seen: Seen | undefined;
  try {
    await run(setting, async (tx) => {
      seen = await look(tx, tables);
      if (end === 'exception') throw new Abort();
      if (end === 'sql-error') await tx.query('SELECT 1 / 0');
    });
  } catch (error) {
    const expected =
      (end === 'exception' && error instanceof Abort) ||
      (end === 'sql-error' && (error as { code?: string }).code === '22012');
    if (!expected) throw error;
  }
  if (!seen) throw new Error('the transaction did not run');
  return seen;
}

export async function runPoolerReuse(options: PoolerOptions): Promise<PoolerResult> {
  const { clients, tables, tenants, attempts = 50 } = options;
  if (tables.length === 0) throw new Error('no table to look at');
  // A leak counts in every round, also in one that did not stay on one connection.
  const findings: Finding[] = [];
  for (let round = 0; round < attempts; round++) {
    const pids = new Set<number>();
    const steps: string[] = [];
    for (const { client, tenant, end } of STEPS) {
      const setting = tenant === null ? null : tenants[tenant];
      const seen = await take(clients[client], setting, end, tables);
      pids.add(seen.pid);
      const who = `client ${String(client + 1)}, ${tenant === null ? 'no context' : `tenant ${'AB'.charAt(tenant)}`}`;
      for (const [table, rows] of seen.rows) {
        const add = (check: Finding['check'], detail: string) => {
          findings.push({ check, table, kind: 'violation', detail: `${who}: ${detail}` });
        };
        const foreign = rows.filter((owner) => owner !== setting).length;
        steps.push(
          `pid ${String(seen.pid)}, ${who}, ends with ${end}: ${table} own=${String(rows.length - foreign)} foreign=${String(foreign)}`,
        );
        if (setting === null) {
          if (rows.length > 0) add('no-context-select', `${String(rows.length)} row(s) visible`);
          if ((seen.setting ?? '') !== '') add('bad-context', 'a tenant context was left behind');
        } else {
          if (foreign > 0) add('foreign-select', `${String(foreign)} row(s) of another tenant`);
          if (foreign === rows.length) add('own-visible', 'the tenant sees no row of its own');
        }
      }
    }
    const [pid] = pids;
    if (pid !== undefined && pids.size === 1) return { pid, steps, findings };
  }
  throw new NoReuseError(
    `no server connection served two tenants in ${String(attempts)} rounds: nothing was proven`,
  );
}
