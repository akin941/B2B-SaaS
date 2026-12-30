/** The behaviour gate: every tenant table of the migrated schema, through the real pooler. */
import { TenantTxRefusedError } from '@aibos/db';
import type { ScratchDb } from '@aibos/db/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MIN_TENANT_TABLES, TRIED_ELSEWHERE } from '../../src/leak-gate/allowlist.ts';
import { tableName, tableSql } from '../../src/leak-gate/bench.ts';
import { SOURCES, type IndirectResult } from '../../src/leak-gate/indirect.ts';
import { appendOnlyFactories, rowFactories } from '../../src/leak-gate/rows.ts';
import { throughWithTenantTx } from './application.ts';
import {
  createTemplate,
  extraRoots,
  openCopy,
  openPath,
  PARTS,
  PATHS,
  type Copy,
  type Part,
} from './behaviour-database.ts';
import { cell, probeProblems, recorder } from './probes.ts';

const SAMPLES = ['app.leak_sample', 'app.leak_sample_child'];

// Made here and not in a hook: the tests below are one per table, and the tables are those of the
// catalogue of this very database, so that a new one is covered without anyone listing it.
/** Takes out every cell whose name holds `part`. */
const drop = (probes: Map<string, unknown>, part: string) => {
  for (const key of probes.keys()) if (key.includes(part)) probes.delete(key);
};

const template: ScratchDb = await createTemplate(extraRoots());
const copy: Copy = await openCopy(template);
const catalogue = await copy.audit();
const tenantNames = catalogue.tenantTables.map(tableName);
const globalNames = catalogue.globalTables.map(tableName);
const personNames = catalogue.personTables.map(tableName);
const preLogin = catalogue.tenantTables.filter(({ auth }) => auth.length > 0).map(tableName);

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

/**
 * How many probes of each kind a tenant table gets on every path, whatever its columns. A number
 * that changes means that the suite tries more or less than before: fewer needs the owner
 * (README.md). Where one tenant attacks, the record names it (`foreign-select A`).
 */
const ATTACKS = {
  'own-row': 19,
  'foreign-select': 9,
  'foreign-update': 6,
  'foreign-delete': 6,
  'foreign-insert': 7,
  'tenant-move': 2,
} as const;
/** What one tenant, A or B, must have tried: `kinds`, under its name. */
const by = (side: 'A' | 'B', kinds: Readonly<Record<string, number>>) =>
  Object.fromEntries(Object.entries(kinds).map(([kind, count]) => [`${kind} ${side}`, count]));
const TENANT_TABLE = {
  runtime: {
    // Both ways round.
    ...by('A', ATTACKS),
    ...by('B', ATTACKS),
    // Without a usable context, where nobody attacks in particular.
    'foreign-select': 4,
    'foreign-update': 2,
    'foreign-delete': 2,
    'foreign-insert': 5,
    'no-context-select': 8,
    'no-context-update': 4,
    'no-context-delete': 4,
    'no-context-insert': 10,
    'bad-context': 26,
    ...by('A', { truncate: 1 }),
  },
  owner: by('A', { 'owner-access': 30 }),
  auth: by('A', { 'auth-access': 31 }),
};
/** For each foreign key to a tenant table and for each tenant: both actions. */
const PER_REFERENCE = 4;
/** A list everyone reads, and a table no role may use. */
const [LOOKUP, UNUSED] = [52, 2];
/** An insert-only table: what does not depend on the columns, and what each column adds. */
const [APPEND_ONLY, PER_COLUMN] = [16, 3];
/** The tables whose probes depend on the rows their factory makes, by name. */
const GLOBAL: Readonly<Record<string, number>> = { 'app.app_user': 99 };
const PRE_LOGIN: Readonly<Record<string, number>> = {
  'app.tenant': 103,
  'app.membership': 119,
  'app.active_tenant': 74,
};

/** Read from the catalogue apart from what the suite reads, so that the two can differ. */
const REFERENCE_KEYS = `
SELECT count(*)::int AS keys FROM pg_catalog.pg_constraint k
WHERE k.contype = 'f' AND k.conrelid = $1::regclass AND k.confrelid = ANY ($2::regclass[])
  AND EXISTS (
    SELECT FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id'
      AND NOT (a.attgenerated <> '' AND a.atttypid = 'boolean'::regtype))`;

/** What the indirect part reads with each application role, as its statements are named. */
async function indirectReads(): Promise<string[]> {
  const reads: string[] = [];
  for (const role of ['app_runtime', 'app_auth'] as const) {
    const client = role === 'app_runtime' ? copy.runtime : copy.auth;
    const { runWith } = copy.executors(client, role);
    const { rows } = await runWith(copy.tenants[0], (tx) => tx.query(SOURCES));
    for (const { name, callable, read } of rows) {
      const elsewhere = TRIED_ELSEWHERE.some(({ object }) => object === name);
      if (read === null || (!callable && elsewhere)) continue;
      for (const context of ['a tenant without rows', 'no context', 'a tenant with rows']) {
        reads.push(`${String(name)} as ${role}, ${context}: read`);
      }
    }
  }
  return reads;
}

async function expectedProbes() {
  const expected = new Map<string, Record<string, number>>();
  /** For a cell whose number nobody has written: where to write it. */
  const unwritten = new Map<string, string>();
  const reads = Object.fromEntries((await indirectReads()).map((read) => [read, 1]));
  const tables = catalogue.tenantTables.map(tableSql);
  for (const path of PATHS) {
    const add = (table: string, part: Part, kinds: Record<string, number>) => {
      expected.set(cell(path, table, part), kinds);
    };
    for (const table of catalogue.tenantTables) {
      const name = tableName(table);
      const [row] = (
        await copy.superuser.query<{ keys: number }>(REFERENCE_KEYS, [tableSql(table), tables])
      ).rows;
      const references = (row?.keys ?? 0) * PER_REFERENCE;
      // Values of another tenant's row: free, but where one is unique across tenants on purpose.
      const unique = rowFactories.get(name)?.acrossTenants?.length ?? 0;
      const sides = {
        'shared-key': unique === 0 ? 1 : 2 + unique,
        ...(references > 0 && { 'foreign-reference': references }),
      };
      add(name, 'runtime', { ...TENANT_TABLE.runtime, ...by('A', sides), ...by('B', sides) });
      add(name, 'owner', TENANT_TABLE.owner);
      add(name, 'auth', TENANT_TABLE.auth);
      if (Object.keys(reads).length > 0) add(name, 'indirect', reads);
    }
    for (const table of catalogue.globalTables) {
      const name = tableName(table);
      const { app_runtime: runtime, app_auth: auth } = table.privileges;
      const values = appendOnlyFactories.get(name)?.values();
      const count = table.lookup
        ? LOOKUP
        : runtime.length + auth.length === 0
          ? UNUSED
          : values
            ? APPEND_ONLY + PER_COLUMN * Object.keys(values).length
            : (GLOBAL[name] ?? 0);
      if (count === 0) unwritten.set(cell(path, name, 'global'), 'GLOBAL');
      add(name, 'global', { 'global-access': count });
    }
    for (const name of [...preLogin, ...personNames]) {
      if (!(name in PRE_LOGIN)) unwritten.set(cell(path, name, 'preLogin'), 'PRE_LOGIN');
      add(name, 'preLogin', { 'auth-access': PRE_LOGIN[name] ?? 0 });
    }
  }
  return { expected, unwritten };
}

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

  const tried = recorder();
  /**
   * One test per table, so that the time of a test does not grow with the number of tables. The
   * tests of a path share its connections, as the tables of one run do, and run in their order.
   */
  describe.each(PATHS)('keeps every tenant table apart in every statement: %s', (path) => {
    let opened: Awaited<ReturnType<typeof openPath>>;
    const checked = Object.fromEntries(PARTS.map((part) => [part, [] as string[]]));
    const writable = new Set<string>();
    const takes = new Set<string>();
    let personTransactions = 0;

    beforeAll(async () => {
      opened = await openPath(copy, path, catalogue);
    });

    async function tryTable(name: string, parts: readonly Part[]) {
      const { db, authDb, judge } = opened;
      const withTenantTx = db && vi.spyOn(Object.getPrototypeOf(db) as typeof db, 'withTenantTx');
      const withUserTx =
        authDb && vi.spyOn(Object.getPrototypeOf(authDb) as typeof authDb, 'withUserTx');
      try {
        const result = await judge(name, parts, (part, probe) => {
          tried.add(path, part, probe);
        });
        for (const part of parts) checked[part]?.push(...result[part].checked);
        // Absent where the part was not run.
        const indirect = result.indirect as IndirectResult | undefined;
        for (const source of indirect?.writable ?? []) writable.add(source);
        for (const source of indirect?.takes ?? []) takes.add(source);
        for (const part of parts) {
          expect(result[part].findings, part).toEqual([]);
          expect(result[part].checked, part).toEqual([name]);
        }
        if (withTenantTx && parts.includes('runtime')) {
          expect(withTenantTx.mock.calls.length).toBeGreaterThan(100);
        }
        personTransactions += withUserTx?.mock.calls.length ?? 0;
      } finally {
        withTenantTx?.mockRestore();
        withUserTx?.mockRestore();
      }
    }

    it.each(tenantNames)('%s', async (name) => {
      const parts: Part[] = ['runtime', 'owner', 'auth', 'indirect'];
      await tryTable(name, preLogin.includes(name) ? [...parts, 'preLogin'] : parts);
    });

    it.each(globalNames)('%s, of no tenant', async (name) => {
      await tryTable(name, ['global']);
    });

    it.each(personNames)('%s, of a person', async (name) => {
      await tryTable(name, ['preLogin']);
    });

    // What no single table can show.
    it('has left out no table and no source', () => {
      const sorted = (names: readonly string[]) => [...names].sort();
      for (const part of PARTS) {
        const names = sorted(checked[part] ?? []);
        console.log(`${part}: checked ${String(names.length)} table(s): ${names.join(', ')}`);
      }
      for (const part of ['runtime', 'owner', 'auth', 'indirect']) {
        expect(sorted(checked[part] ?? []), part).toEqual(sorted(tenantNames));
      }
      expect(sorted(checked['global'] ?? [])).toEqual(sorted(globalNames));
      expect(sorted(checked['preLogin'] ?? [])).toEqual(sorted([...preLogin, ...personNames]));
      expect(globalNames).toContain('app.app_user');
      expect(sorted(preLogin)).toEqual(['app.membership', 'app.tenant']);
      // Of a person: tried as one, and never counted as a table of a tenant.
      expect(personNames).toEqual(['app.active_tenant']);
      expect(tenantNames).not.toContain('app.active_tenant');
      expect(tenantNames.length).toBeGreaterThanOrEqual(MIN_TENANT_TABLES + SAMPLES.length);
      if (opened.authDb) expect(personTransactions).toBeGreaterThan(50);
      // Each on its own cannot tell: a source may take the rows of a table that was not its turn.
      expect([...writable].filter((source) => !takes.has(source))).toEqual([]);
    });
  });

  // After the tests above, which have recorded what they judged.
  it('has tried every table on every path with every kind of statement', async () => {
    const { expected, unwritten } = await expectedProbes();
    const problems = probeProblems(expected, tried.probes(), unwritten);
    expect(problems).toEqual([]);
  });

  it.each<[string, (probes: Map<string, Record<string, number>>, key: string) => void]>([
    [
      'a table',
      (probes) => {
        drop(probes, ` | app.tenant | `);
      },
    ],
    [
      'a path',
      (probes) => {
        drop(probes, `${PATHS[2]} | `);
      },
    ],
    [
      'a part',
      (probes) => {
        drop(probes, ` | owner`);
      },
    ],
    [
      'a kind',
      (probes, key) => {
        delete probes.get(key)?.['foreign-delete A'];
      },
    ],
    [
      'one statement of a kind',
      (probes, key) => {
        const kinds = probes.get(key);
        if (kinds) kinds['foreign-select B'] = (kinds['foreign-select B'] ?? 0) - 1;
      },
    ],
    [
      'one of the two tenants attacking',
      (probes, key) => {
        const kinds = probes.get(key);
        for (const kind of Object.keys(kinds ?? {})) {
          if (kind.endsWith(' B')) delete kinds?.[kind];
        }
      },
    ],
    [
      'everything',
      (probes) => {
        probes.clear();
      },
    ],
  ])('would notice that %s was not tried', async (_, spoil) => {
    const { expected } = await expectedProbes();
    const probes = new Map([...expected].map(([key, kinds]) => [key, { ...kinds }]));
    expect(probeProblems(expected, probes)).toEqual([]);
    spoil(probes, cell(PATHS[0], 'app.tenant', 'runtime'));
    expect(probeProblems(expected, probes)).not.toEqual([]);
  });

  it('says where to write the number of a table that has none', () => {
    const tried = new Map([['path | app.new | global', { 'global-access': 7 }]]);
    const expected = new Map([['path | app.new | global', { 'global-access': 0 }]]);
    const notes = new Map([['path | app.new | global', 'GLOBAL']]);
    expect(probeProblems(expected, tried, notes)).toEqual([
      'path | app.new | global: global-access: 7 probe(s), expected 0 (write the number in GLOBAL)',
    ]);
  });

  it('takes an empty list for a failure', () => {
    expect(probeProblems(new Map(), new Map())).toEqual([
      'nothing is expected',
      'nothing was tried',
    ]);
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
