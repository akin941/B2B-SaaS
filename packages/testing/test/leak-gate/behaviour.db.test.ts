/** The behaviour gate: every tenant table of the migrated schema, through the real pooler. */
import { TenantTxRefusedError } from '@aibos/db';
import type { ScratchDb } from '@aibos/db/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MIN_TENANT_TABLES } from '../../src/leak-gate/allowlist.ts';
import { tableName, tableSql } from '../../src/leak-gate/bench.ts';
import { throughWithTenantTx } from './application.ts';
import { createTemplate, extraRoots, openCopy, type Copy } from './behaviour-database.ts';

const SAMPLES = ['app.leak_sample', 'app.leak_sample_child'];

let template: ScratchDb;
let copy: Copy;

beforeAll(async () => {
  template = await createTemplate(extraRoots());
  copy = await openCopy(template);
});

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

describe('the migrated schema with the sample tables', () => {
  it('has no catalog leak', async () => {
    const { tenantTables, violations } = await copy.audit(MIN_TENANT_TABLES + SAMPLES.length);
    expect(violations).toEqual([]);
    expect(tenantTables.map(tableName)).toEqual(expect.arrayContaining(SAMPLES));
  });

  // What the server sees, not what the client was told to use.
  it('is used through the pooler as the application roles', async () => {
    const sql = `SELECT current_user::text AS role, session_user::text AS login,
                        host(inet_client_addr()) AS address`;
    type Seen = Record<'role' | 'login' | 'address', string>;
    for (const role of ['app_runtime', 'app_auth'] as const) {
      const [pooled] = (await copy[role === 'app_runtime' ? 'runtime' : 'auth'].query<Seen>(sql))
        .rows;
      const [direct] = (await (await copy.connect(role)).query<Seen>(sql)).rows;
      expect(pooled).toMatchObject({ role, login: role });
      expect(direct).toMatchObject({ role, login: role });
      expect(pooled?.address).toMatch(/^[\d.:a-f]+$/);
      expect(pooled?.address).not.toBe(direct?.address);
    }
  });

  // The first two prove the path the product uses, the last one that the database keeps the
  // tenants apart also when that path is not taken.
  it.each([
    'through withTenantTx and the pooler',
    'through withTenantTx, without a pooler',
    'by the database alone',
  ])('keeps every tenant table apart in every statement: %s', async (path) => {
    const { tenantTables, globalTables, personTables } = await copy.audit();
    const names = tenantTables.map(tableName);
    const via = path.endsWith('the pooler') ? 'pooler' : 'direct';
    const db = path.startsWith('through') ? await copy.application({ via }) : undefined;
    const withTenantTx = db && vi.spyOn(Object.getPrototypeOf(db) as typeof db, 'withTenantTx');
    // The pre-login role by its own path as well.
    const authDb = db && (await copy.preLogin({ via }));
    const withUserTx =
      authDb && vi.spyOn(Object.getPrototypeOf(authDb) as typeof authDb, 'withUserTx');
    const result = await copy.behaviour(undefined, undefined, db, authDb);
    if (withUserTx) {
      expect(withUserTx.mock.calls.length).toBeGreaterThan(50);
      withUserTx.mockRestore();
    }
    if (withTenantTx) {
      console.log(`${path}: ${String(withTenantTx.mock.calls.length)} transactions`);
      expect(withTenantTx.mock.calls.length).toBeGreaterThan(100 * names.length);
      withTenantTx.mockRestore();
    }
    const readBeforeLogin = tenantTables.filter(({ auth }) => auth.length > 0).map(tableName);
    const tried = {
      ...{ runtime: names, owner: names, auth: names, indirect: names },
      global: globalTables.map(tableName).sort(),
      preLogin: [...readBeforeLogin, ...personTables.map(tableName)],
    };
    for (const part of Object.keys(tried) as (keyof typeof tried)[]) {
      const { checked, findings } = result[part];
      console.log(`${part}: checked ${String(checked.length)} table(s): ${checked.join(', ')}`);
      expect(findings).toEqual([]);
      expect(part === 'global' ? checked.sort() : checked).toEqual(tried[part]);
    }
    expect(tried.global).toContain('app.app_user');
    expect(readBeforeLogin.sort()).toEqual(['app.membership', 'app.tenant']);
    // Of a person: tried as one, and never counted as a table of a tenant.
    expect(personTables.map(tableName)).toEqual(['app.active_tenant']);
    expect(names).not.toContain('app.active_tenant');
    expect(names.length).toBeGreaterThanOrEqual(MIN_TENANT_TABLES + SAMPLES.length);
  });

  // Why these alone run on the raw executor also for a valid tenant.
  it('has no COPY and no TRUNCATE through withTenantTx', async () => {
    const run = throughWithTenantTx(await copy.application({ via: 'pooler' }));
    const { tenantTables } = await copy.audit();
    for (const table of tenantTables.map(tableSql)) {
      for (const sql of [
        `COPY ${table} TO STDOUT`,
        `COPY ${table} FROM STDIN`,
        `TRUNCATE ${table}`,
      ]) {
        const call = run(copy.tenants[0], (tx) => tx.query(sql));
        await expect(call, sql).rejects.toThrow(TenantTxRefusedError);
      }
    }
  });
});

/**
 * All sessions of the application share one role, so PostgreSQL shows each the statements of the
 * others, whatever the tenant. Row-level security cannot prevent it; parameters can.
 */
describe('known limit: pg_stat_activity', () => {
  /** What a session in the context of A reads of the last statement of a session of B. */
  async function visible(reader: 'app_runtime' | 'app_auth', text: string, values?: unknown[]) {
    const [a, b] = copy.tenants;
    const context = (tenant: string) => `SET app.tenant_id = '${tenant}'`;
    const victim = await copy.connect('app_runtime');
    await victim.query(context(b));
    const { rows: pids } = await victim.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await victim.query(text, values);
    const observer = await copy.connect(reader);
    await observer.query(context(a));
    const { rows } = await observer.query<{ query: string }>(
      'SELECT query FROM pg_stat_activity WHERE pid = $1',
      [pids[0]?.pid],
    );
    return rows.map((row) => row.query);
  }

  it("shows a tenant's session the literals in another tenant's statement", async () => {
    const text = `SELECT id FROM app.leak_sample WHERE code = 'secret-${randomUUID()}'`;
    expect(await visible('app_runtime', text)).toEqual([text]);
  });

  it('shows no value that was sent as a parameter', async () => {
    const text = 'SELECT id FROM app.leak_sample WHERE code = $1';
    expect(await visible('app_runtime', text, [`secret-${randomUUID()}`])).toEqual([text]);
  });

  it('shows app_auth no statement of app_runtime', async () => {
    const text = `SELECT '${randomUUID()}'`;
    expect(await visible('app_auth', text)).toEqual(['<insufficient privilege>']);
  });
});

/**
 * What row-level security does not hide from a session that may run any SQL. The application lets
 * nobody do that; these tests record PostgreSQL's behaviour, so that a change is noticed and
 * README.md stays true.
 */
describe('known limit: how much there is, and other sessions', () => {
  const stranger = randomUUID();
  const asStranger = <T extends object>(sql: string) =>
    copy.executors(copy.runtime, 'app_runtime').runAs(stranger, async (tx) => {
      await tx.query('SET LOCAL enable_indexscan = off');
      await tx.query('SET LOCAL enable_bitmapscan = off');
      return (await tx.query(sql)).rows as T[];
    });

  /** Rows of all tenants, from the superuser. */
  async function total(): Promise<number> {
    await copy.superuser.query('ANALYZE app.leak_sample');
    const { rows } = await copy.superuser.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.leak_sample',
    );
    expect(rows[0]?.n).toBeGreaterThan(0);
    return rows[0]?.n ?? 0;
  }

  it('EXPLAIN ANALYZE counts the rows the policy removed', async () => {
    const plan = await asStranger<Record<string, string>>(
      'EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT * FROM app.leak_sample',
    );
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain(`Rows Removed by Filter: ${String(await total())}`);
  });

  it('pg_class and pg_stat_user_tables tell the number of rows of all tenants', async () => {
    const all = await total();
    const [counts] = await asStranger<{ estimate: number; live: number }>(
      `SELECT c.reltuples::int AS estimate, s.n_live_tup::int AS live
       FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid
       WHERE c.oid = 'app.leak_sample'::regclass`,
    );
    expect(counts).toEqual({ estimate: all, live: all });
  });

  // So the internal id of somebody else's row is no secret to whoever can run EXPLAIN.
  it('EXPLAIN estimates tell where the ids of the rows of others lie', async () => {
    await copy.superuser.query(
      `INSERT INTO app.leak_sample (tenant_id, id, code)
         SELECT '${copy.tenants[1]}', ('80000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
                'estimate-' || n FROM generate_series(1, 5000) n`,
    );
    await total();
    const estimate = async (id: string) => {
      const [plan] = await asStranger<Record<string, string>>(
        `EXPLAIN SELECT 1 FROM app.leak_sample WHERE id < '${id}'`,
      );
      return Number(/rows=(\d+)/.exec(plan?.['QUERY PLAN'] ?? '')?.[1]);
    };
    const below = await estimate('7fffffff-ffff-4fff-8fff-ffffffffffff');
    const above = await estimate('80000000-0000-4000-9000-000000000000');
    expect(above).toBeGreaterThan(10 * below);
    expect(await asStranger('SELECT id FROM app.leak_sample')).toEqual([]);
  });

  it('pg_stats, with values from the rows, shows nothing', async () => {
    await total();
    const sql = `SELECT attname FROM pg_stats WHERE tablename = 'leak_sample'`;
    expect((await copy.superuser.query(sql)).rows.length).toBeGreaterThan(0);
    expect(await asStranger(sql)).toEqual([]);
  });

  it('a MERGE without a condition fails when the table has rows of others', async () => {
    const merge = `MERGE INTO app.leak_sample USING (SELECT 1) AS one ON true
                   WHEN MATCHED THEN DELETE`;
    await expect(asStranger(merge)).rejects.toThrow('target row violates row-level security');
  });

  // Both sessions are app_runtime's, so PostgreSQL itself would allow it: the bootstrap does not.
  it.each(['pg_cancel_backend', 'pg_terminate_backend'])(
    "a tenant's session cannot reach the session of another with %s",
    async (name) => {
      const victim = await copy.connect('app_runtime');
      try {
        const { rows } = await victim.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await expect(asStranger(`SELECT ${name}(${String(rows[0]?.pid)})`)).rejects.toMatchObject({
          code: '42501',
        });
        await expect(victim.query('SELECT 1')).resolves.toMatchObject({ rowCount: 1 });
      } finally {
        await victim.end();
      }
    },
  );
});
