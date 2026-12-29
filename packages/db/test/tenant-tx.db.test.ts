/** `withTenantTx` against real databases, through the pooler unless a test says otherwise. */
import { newId, type TenantContext } from '@aibos/contracts';
import { CompiledQuery, sql } from 'kysely';
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueTenantContext } from '../src/bootstrap/index.ts';
import {
  NestedTenantTxError,
  TenantContextError,
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxRefusedError,
  type Db,
  type TenantTx,
} from '../src/index.ts';
import type { ScratchDb } from '../src/test-support/index.ts';
import {
  contextOf,
  createSampleDatabase,
  input,
  insertSample,
  openDb,
  samplesOf,
  visibleTenants,
} from './gate.ts';

let scratch: ScratchDb;
let superuser: pg.Client;
/** Pools of the shared tests: several connections, and only one. */
let db: Db;
let single: Db;
let a: TenantContext;
let b: TenantContext;

beforeAll(async () => {
  scratch = await createSampleDatabase();
  superuser = await scratch.connect('superuser');
  db = await openDb(scratch, { poolSize: 5 });
  single = await openDb(scratch, { poolSize: 1, via: 'direct' });
  a = contextOf(db);
  b = contextOf(db);
  for (const ctx of [a, b]) await db.withTenantTx(ctx, (tx) => insertSample(tx, ctx.tenantId));
});

afterAll(async () => {
  await Promise.all([db.close(), single.close(), superuser.end()]);
  await scratch.drop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const kill = (pid: number) => superuser.query('SELECT pg_terminate_backend($1, 5000)', [pid]);

/** What is really stored, whoever it belongs to. */
async function stored(code: string): Promise<string[]> {
  const text = 'SELECT tenant_id FROM app.leak_sample WHERE code = $1';
  const { rows } = await superuser.query<{ tenant_id: string }>(text, [code]);
  return rows.map((row) => row.tenant_id);
}

/** Text as a template literal gives it, for what only the later checks can refuse. */
const template = (text: string) => {
  const parts = [text];
  return sql(Object.assign(parts, { raw: parts }));
};

const one = async <T>(tx: TenantTx, query: ReturnType<typeof sql<T>>): Promise<T> => {
  const { rows } = await query.execute(tx);
  if (rows[0] === undefined) throw new Error('no row');
  return rows[0];
};
const pidOf = async (tx: TenantTx) =>
  (await one(tx, sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`)).pid;
const settings = (tx: TenantTx) =>
  one(
    tx,
    sql<Record<'tenant' | 'actor' | 'path', string>>`
      SELECT current_setting('app.tenant_id') AS tenant, current_setting('app.actor_id') AS actor,
             current_setting('search_path') AS path`,
  );

describe('the context', () => {
  it('lets a tenant see its own rows and no others', async () => {
    for (const ctx of [a, b]) {
      const visible = await db.withTenantTx(ctx, visibleTenants);
      expect(visible.length).toBeGreaterThan(0);
      expect(new Set(visible)).toEqual(new Set([ctx.tenantId]));
    }
  });

  it('refuses to write a row of another tenant', async () => {
    const code = newId();
    await expect(db.withTenantTx(a, (tx) => insertSample(tx, b.tenantId, code))).rejects.toThrow(
      'violates row-level security policy',
    );
    expect(await stored(code)).toEqual([]);
  });

  it('is set with the actor and a fixed search_path', async () => {
    const path = 'pg_catalog, app, pg_temp';
    const tenantId = newId();
    const person = { userId: newId(), membershipId: newId() };
    const serviceIdentityId = newId();
    const actors = [
      [{ type: 'human', ...person }, person.membershipId],
      [{ type: 'agent', serviceIdentityId }, serviceIdentityId],
      [{ type: 'agent', serviceIdentityId, onBehalfOf: person }, serviceIdentityId],
      [{ type: 'system', name: 'tenant-provisioning' }, 'system:tenant-provisioning'],
    ] as const;
    for (const [actor, id] of actors) {
      const ctx = issueTenantContext(db, { tenantId, actor, requestId: newId() });
      const seen = await db.withTenantTx(ctx, settings);
      expect(seen).toEqual({ tenant: tenantId, actor: id, path });
    }
  });

  it('is an issued object, frozen to its depth and without the caller’s own objects', () => {
    const given = input();
    const ctx = issueTenantContext(db, given);
    expect(ctx).toEqual(given);
    expect(ctx.actor).not.toBe(given.actor);
    expect(Object.isFrozen(ctx) && Object.isFrozen(ctx.actor)).toBe(true);
    const agent = { type: 'agent', serviceIdentityId: newId() } as const;
    const onBehalfOf = { userId: newId(), membershipId: newId() };
    const deep = issueTenantContext(db, { ...given, actor: { ...agent, onBehalfOf } });
    expect(deep.actor.type === 'agent' && Object.isFrozen(deep.actor.onBehalfOf)).toBe(true);
  });

  it('is not issued for wrong input, whose values are not repeated', () => {
    const wrong = [
      [{ ...input('not-a-uuid') }, 'tenantId'],
      [{ ...input(''), requestId: 'x' }, 'tenantId, requestId'],
      [{ ...input(), actor: { type: 'human', userId: newId() } }, 'actor.membershipId'],
      [undefined, 'input'],
    ] as const;
    for (const [value, fields] of wrong) {
      expect(() => issueTenantContext(db, value as never)).toThrow(
        new TenantContextError(`Invalid tenant context: ${fields}`),
      );
    }
    const fake = { withTenantTx: vi.fn(), ping: vi.fn(), close: vi.fn() };
    expect(() => issueTenantContext(fake, input())).toThrow(TenantContextError);
  });

  it('is refused before anything reaches the database unless it was issued for this Db', async () => {
    const connect = vi.spyOn(pg.Pool.prototype, 'connect');
    const query = vi.spyOn(pg.Client.prototype, 'query');
    const fn = vi.fn(() => Promise.resolve('ran'));
    const forged: [string, unknown][] = [
      ['missing', undefined],
      ['null', null],
      ['empty', {}],
      ['a tenant id alone', a.tenantId],
      ['the right shape', input(a.tenantId)],
      ['an empty tenant', input('')],
      ['a malformed tenant', input('not-a-uuid')],
      ['a spread copy', { ...a }],
      ['a deep copy', structuredClone(a)],
      ['an object that inherits from one', Object.create(a)],
      ['a proxy of one', new Proxy(a, {})],
      ['a context of another Db', contextOf(single, a.tenantId)],
    ];
    for (const [name, ctx] of forged) {
      const call = db.withTenantTx(ctx as TenantContext, fn);
      await expect(call, name).rejects.toThrow(TenantContextError);
    }
    expect(fn).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();

    // The same observers do see a legitimate call.
    expect(await db.withTenantTx(a, fn)).toBe('ran');
    expect(connect).toHaveBeenCalledTimes(1);
    const texts = query.mock.calls.map(([sent]) =>
      typeof sent === 'string' ? sent : (sent as unknown as { text: string }).text,
    );
    expect(texts).toEqual([
      expect.stringMatching(/^BEGIN;/),
      expect.stringContaining('app.open_tenant_transaction('),
      'COMMIT',
    ]);
  });
});

describe('without a context', () => {
  it.each(['direct', 'pooler'] as const)(
    'app_runtime reads no row and cannot insert one: %s',
    async (via) => {
      const client = await scratch.connect('app_runtime', via);
      try {
        expect((await client.query('SELECT * FROM app.leak_sample')).rows).toEqual([]);
        const insert = 'INSERT INTO app.leak_sample (tenant_id, id, code) VALUES ($1, $2, $3)';
        await expect(client.query(insert, [a.tenantId, newId(), newId()])).rejects.toThrow(
          'violates row-level security policy',
        );
      } finally {
        await client.end();
      }
    },
  );
});

describe('one server connection behind the pooler', () => {
  class Abort extends Error {}
  type End = 'commit' | 'exception' | 'sql-error';

  /** What a transaction saw, whatever its end. */
  async function look(through: Db, ctx: TenantContext, end: End) {
    let seen: { pid: number; tenants: string[]; tenant: string } | undefined;
    const call = through.withTenantTx(ctx, async (tx) => {
      const { tenant } = await settings(tx);
      seen = { pid: await pidOf(tx), tenants: await visibleTenants(tx), tenant };
      if (end === 'exception') throw new Abort();
      if (end === 'sql-error') await sql`SELECT 1 / 0`.execute(tx);
    });
    if (end === 'exception') await expect(call).rejects.toThrow(Abort);
    else if (end === 'sql-error') await expect(call).rejects.toMatchObject({ code: '22012' });
    else await call;
    if (!seen) throw new Error('the callback did not run');
    return seen;
  }

  it.each<End>(['commit', 'exception', 'sql-error'])(
    'serves A, B and a client without context in turn and mixes nothing; A and B end with %s',
    async (end) => {
      const dbs = [await openDb(scratch), await openDb(scratch)] as const;
      const plain = await scratch.connect('app_runtime', 'pooler');
      try {
        const contexts = [contextOf(dbs[0], a.tenantId), contextOf(dbs[1], b.tenantId)] as const;
        let shared: number | undefined;
        for (let round = 0; round < 50 && shared === undefined; round++) {
          const pids = new Set<number>();
          for (const i of [0, 1] as const) {
            const { tenantId } = contexts[i];
            const seen = await look(dbs[i], contexts[i], end);
            expect(seen.tenant).toBe(tenantId);
            expect(seen.tenants.length).toBeGreaterThan(0);
            expect(new Set(seen.tenants)).toEqual(new Set([tenantId]));
            pids.add(seen.pid);
          }
          const { rows } = await plain.query<{ pid: number; tenant: string | null; n: number }>(
            `SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant,
                    (SELECT count(*)::int FROM app.leak_sample) AS n`,
          );
          expect(rows[0]).toMatchObject({ n: 0 });
          expect(rows[0]?.tenant ?? '').toBe('');
          pids.add(rows[0]?.pid ?? 0);
          if (pids.size === 1) [shared] = pids;
        }
        console.log(`${end}: backend ${String(shared)} served A, B and no context`);
        expect(shared).toBeGreaterThan(0);
      } finally {
        await Promise.all([...dbs.map((each) => each.close()), plain.end()]);
      }
    },
  );
});

describe('concurrent calls', () => {
  it.each([
    [1, 2],
    [5, 50],
  ])('do not mix on a pool of %i: %i calls', async (poolSize, calls) => {
    const pool = await openDb(scratch, { poolSize });
    try {
      const contexts = [contextOf(pool, a.tenantId), contextOf(pool, b.tenantId)] as const;
      const work = Array.from({ length: calls }, async (_, i) => {
        const ctx = contexts[i % 2 === 0 ? 0 : 1];
        const code = newId();
        const seen = await pool.withTenantTx(ctx, async (tx) => {
          await insertSample(tx, ctx.tenantId, code);
          // Gives the others time to come in between.
          await sql`SELECT pg_sleep(0.01)`.execute(tx);
          return { ...(await settings(tx)), tenants: await visibleTenants(tx) };
        });
        expect(seen.tenant).toBe(ctx.tenantId);
        expect(new Set(seen.tenants)).toEqual(new Set([ctx.tenantId]));
        return { code, tenantId: ctx.tenantId };
      });
      const written = await Promise.all(work);
      expect(written).toHaveLength(calls);
      for (const { code, tenantId } of written) expect(await stored(code)).toEqual([tenantId]);
    } finally {
      await pool.close();
    }
  });
});

describe('a call inside an open one', () => {
  it.each(['the same tenant', 'another tenant'])('is an error for %s', async (which) => {
    const code = newId();
    const inner = vi.fn(() => Promise.resolve());
    const call = db.withTenantTx(a, async (tx) => {
      await insertSample(tx, a.tenantId, code);
      await db.withTenantTx(which === 'the same tenant' ? a : b, inner);
    });
    await expect(call).rejects.toThrow(NestedTenantTxError);
    expect(inner).not.toHaveBeenCalled();
    expect(await stored(code)).toEqual([]);
  });

  it('leaves the outer one usable when the callback handles the error', async () => {
    const code = newId();
    await db.withTenantTx(a, async (tx) => {
      await expect(db.withTenantTx(a, visibleTenants)).rejects.toThrow(NestedTenantTxError);
      await insertSample(tx, a.tenantId, code);
    });
    expect(await stored(code)).toEqual([a.tenantId]);
  });

  it('is fine once the outer one is over, also from work it started', async () => {
    const started = Promise.withResolvers<undefined>();
    let later: Promise<string[]> | undefined;
    await db.withTenantTx(a, () => {
      later = started.promise.then(() => db.withTenantTx(b, visibleTenants));
      return Promise.resolve();
    });
    started.resolve(undefined);
    expect(new Set(await later)).toEqual(new Set([b.tenantId]));
  });
});

describe('how a call ends', () => {
  it('returns the value after the commit', async () => {
    const code = newId();
    expect(await db.withTenantTx(a, (tx) => insertSample(tx, a.tenantId, code))).toMatchObject({
      code,
    });
    expect(await stored(code)).toEqual([a.tenantId]);
  });

  it('rethrows the very error of the callback and rolls back', async () => {
    const code = newId();
    const error = new Error('mine');
    const call = db.withTenantTx(a, async (tx) => {
      await insertSample(tx, a.tenantId, code);
      throw error;
    });
    await expect(call).rejects.toBe(error);
    expect(await stored(code)).toEqual([]);
    const thrown = db.withTenantTx(a, () => {
      throw error;
    });
    await expect(thrown).rejects.toBe(error);
  });

  it('rejects when the callback hides a failed statement', async () => {
    const [first, second] = [newId(), newId()];
    const call = db.withTenantTx(a, async (tx) => {
      await insertSample(tx, a.tenantId, first);
      await insertSample(tx, a.tenantId, second);
      await insertSample(tx, a.tenantId, second).catch(() => undefined);
      return 'done';
    });
    const error: unknown = await call.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(TenantTxAbortedError);
    expect(error).toMatchObject({ cause: { code: '23505' } });
    expect([...(await stored(first)), ...(await stored(second))]).toEqual([]);
  });

  it('reports no success when the server answers COMMIT with ROLLBACK, for whatever reason', async () => {
    const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
    const aborted: unknown = function (this: pg.Client, ...args: unknown[]) {
      const commit = (args[0] as { text?: string }).text === 'COMMIT';
      return commit ? query.call(this, 'ROLLBACK') : query.apply(this, args);
    };
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(aborted as never);
    await expect(db.withTenantTx(a, visibleTenants)).rejects.toThrow(TenantTxAbortedError);
  });

  it('survives the loss of the connection while a statement runs', async () => {
    const ctx = contextOf(single, a.tenantId);
    const code = newId();
    let pid = 0;
    const call = single.withTenantTx(ctx, async (tx) => {
      await insertSample(tx, a.tenantId, code);
      pid = await pidOf(tx);
      await kill(pid);
      await insertSample(tx, a.tenantId, code);
    });
    await expect(call).rejects.toThrow();
    expect(await stored(code)).toEqual([]);
    expect(await single.withTenantTx(ctx, pidOf)).not.toBe(pid);
  });

  it('never reports success, nor hides the original error, when COMMIT or ROLLBACK cannot run', async () => {
    const ctx = contextOf(single, a.tenantId);
    const code = newId();
    const lost = async (tx: TenantTx) => {
      await insertSample(tx, a.tenantId, code);
      const pid = await pidOf(tx);
      await kill(pid);
      return pid;
    };
    await expect(single.withTenantTx(ctx, lost)).rejects.toThrow();
    const error = new Error('mine');
    const call = single.withTenantTx(ctx, async (tx) => {
      await lost(tx);
      throw error;
    });
    await expect(call).rejects.toBe(error);
    expect(await stored(code)).toEqual([]);
    expect(await single.withTenantTx(ctx, visibleTenants)).not.toEqual([]);
  });

  it('destroys the connection when COMMIT fails, and keeps it after a rollback', async () => {
    const owner = await scratch.connect('app_owner');
    await owner.query(`CREATE TABLE app.late (n int UNIQUE DEFERRABLE INITIALLY DEFERRED);
      ALTER TABLE app.late ENABLE ROW LEVEL SECURITY;
      ALTER TABLE app.late FORCE ROW LEVEL SECURITY;
      CREATE POLICY positive ON app.late USING (n > 0)`);
    await owner.end();
    const ctx = contextOf(single, a.tenantId);
    const pid = await single.withTenantTx(ctx, pidOf);

    await expect(single.withTenantTx(ctx, () => Promise.reject(new Error('x')))).rejects.toThrow();
    expect(await single.withTenantTx(ctx, pidOf)).toBe(pid);

    const call = single.withTenantTx(ctx, (tx) =>
      sql`INSERT INTO app.late VALUES (1), (1)`.execute(tx),
    );
    await expect(call).rejects.toMatchObject({ code: '23505' });
    expect(await single.withTenantTx(ctx, pidOf)).not.toBe(pid);
  });
});

describe('a handle that outlives its call', () => {
  it('runs nothing', async () => {
    let kept: TenantTx | undefined;
    await db.withTenantTx(a, (tx) => {
      kept = tx;
      return Promise.resolve();
    });
    if (!kept) throw new Error('no handle');
    const code = newId();
    const narrowed = samplesOf(kept) as unknown as TenantTx;
    for (const tx of [kept, narrowed, kept.withSchema('app'), kept.withoutPlugins()]) {
      const query = vi.spyOn(pg.Client.prototype, 'query');
      await expect(insertSample(tx, a.tenantId, code)).rejects.toThrow(TenantTxClosedError);
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    }
    expect(await stored(code)).toEqual([]);
  });

  it('cannot run a query that was built in time', async () => {
    const built = await db.withTenantTx(a, (tx) => {
      const query = samplesOf(tx).selectFrom('app.leak_sample').selectAll();
      return Promise.resolve({ run: () => query.execute() });
    });
    await expect(built.run()).rejects.toThrow(TenantTxClosedError);
  });

  it.each(['commits', 'throws'])('stays closed after the callback %s', async (how) => {
    let kept: TenantTx | undefined;
    const call = db.withTenantTx(a, (tx) => {
      kept = tx;
      return how === 'throws' ? Promise.reject(new Error('x')) : Promise.resolve();
    });
    await call.catch(() => undefined);
    await expect(visibleTenants(kept as TenantTx)).rejects.toThrow(TenantTxClosedError);
  });

  it('rolls back and rejects when a query was not awaited', async () => {
    const codes = [newId(), newId()];
    const results: PromiseSettledResult<unknown>[] = [];
    let left: Promise<unknown> | undefined;
    const call = db.withTenantTx(a, (tx) => {
      left = Promise.allSettled(codes.map((code) => insertSample(tx, a.tenantId, code))).then(
        (settled) => results.push(...settled),
      );
      return Promise.resolve('done');
    });
    await expect(call).rejects.toThrow(TenantTxClosedError);
    await left;
    for (const code of codes) expect(await stored(code)).toEqual([]);
    // The first was already on its way; the second was never sent.
    expect(results[1]).toMatchObject({ reason: expect.any(TenantTxClosedError) as unknown });
    expect(await db.withTenantTx(a, visibleTenants)).not.toEqual([]);
  });

  it('keeps the original error when other queries are still running', async () => {
    const code = newId();
    const call = db.withTenantTx(a, (tx) =>
      Promise.all([
        sql`SELECT 1 / 0`.execute(tx),
        sql`SELECT pg_sleep(0.05)`.execute(tx),
        insertSample(tx, a.tenantId, code),
      ]),
    );
    await expect(call).rejects.toMatchObject({ code: '22012' });
    expect(await stored(code)).toEqual([]);
  });

  it('runs concurrent queries one after another', async () => {
    const values = await db.withTenantTx(a, (tx) =>
      Promise.all([1, 2, 3, 4].map((n) => one(tx, sql<{ n: number }>`SELECT ${n}::int AS n`))),
    );
    expect(values.map(({ n }) => n)).toEqual([1, 2, 3, 4]);
  });
});

describe('the handle', () => {
  it('has no way to another transaction or to the connection', async () => {
    await db.withTenantTx(a, async (tx) => {
      expect(tx.isTransaction).toBe(true);
      for (const name of ['transaction', 'startTransaction', 'connection', 'destroy'] as const) {
        const members = tx as unknown as Record<typeof name, () => unknown>;
        expect(() => members[name](), name).toThrow('for a Transaction is not supported');
      }
      const executor = tx.getExecutor();
      expect(() => executor.provideConnection(() => Promise.resolve())).toThrow(
        TenantTxRefusedError,
      );
      expect(() => executor.withConnectionProvider({} as never)).toThrow(TenantTxRefusedError);
      const streamed = samplesOf(tx).selectFrom('app.leak_sample').selectAll().stream();
      await expect(streamed.next()).rejects.toThrow(TenantTxRefusedError);
      const signal = new AbortController().signal;
      await expect(sql`SELECT 1`.execute(tx, { signal })).rejects.toThrow(TenantTxRefusedError);
    });
  });

  // Checked by `tsc`. ESLint refuses the members as well: Kysely marks them as deprecated.
  it('says so in its type', () => {
    type Never<K extends 'transaction' | 'startTransaction' | 'connection' | 'destroy'> = [
      ReturnType<TenantTx[K]>,
    ] extends [never]
      ? true
      : false;
    const never: [Never<'transaction'>, Never<'startTransaction'>] = [true, true];
    const neither: [Never<'connection'>, Never<'destroy'>] = [true, true];
    const typed = (tx: TenantTx) => {
      // @ts-expect-error a package names its tables first
      void tx.selectFrom('app.leak_sample');
      return samplesOf(tx).selectFrom('app.leak_sample').select('code');
    };
    expect([never, neither, typeof typed]).toEqual([[true, true], [true, true], 'function']);
  });

  it('runs no SQL text that Kysely did not build', async () => {
    await db.withTenantTx(a, async (tx) => {
      const query = sql<{ n: number }>`SELECT 1 AS n`.compile(tx);
      expect((await tx.executeQuery(query)).rows).toEqual([{ n: 1 }]);
      for (const other of [{ ...query }, CompiledQuery.raw('SELECT 1')]) {
        await expect(tx.executeQuery(other)).rejects.toThrow(TenantTxRefusedError);
      }
    });
  });

  it.each([
    'COMMIT',
    'commit',
    ' ROLLBACK',
    'END',
    'ABORT',
    'BEGIN',
    'START TRANSACTION',
    'SAVEPOINT s',
    'RELEASE s',
    'PREPARE TRANSACTION $$x$$',
    "SET app.tenant_id = 'x'",
    "SET LOCAL app.tenant_id = 'x'",
    'SET SESSION ROLE postgres',
    'RESET ALL',
    'DISCARD ALL',
    'DO $$BEGIN NULL; END$$',
    'CALL app.p()',
    'COPY app.leak_sample TO STDOUT',
    'TRUNCATE app.leak_sample',
    'EXPLAIN ANALYZE SELECT * FROM app.leak_sample',
    'LISTEN x',
    'LOCK TABLE app.leak_sample',
    'CREATE TABLE app.t ()',
    '/* /* */ SELECT */ COMMIT',
    '-- SELECT\nCOMMIT',
    "SELECT set_config('app.tenant_id', 'x', true)",
    `SELECT pg_catalog."SET_CONFIG"('app.tenant_id', 'x', false)`,
    `SELECT U&"set\\005fconfig"('app.tenant_id', 'x', true)`,
    'SELECT query_to_xml($1, true, false, $2)',
    'SELECT query_to_xmlschema($1, true, false, $2)',
    'SELECT query_to_xml_and_xmlschema($1, true, false, $2)',
    'SELECT * FROM ts_stat($1)',
    'SELECT ts_rewrite($1::tsquery, $2)',
    "UPDATE pg_settings SET setting = 'off' WHERE name = 'row_security'",
    "SELECT app.open_tenant_transaction($1, 'x')",
    'SELECT app.open_user_transaction($1)',
    '',
  ])('refuses to send %j, and goes on', async (text) => {
    const code = newId();
    await db.withTenantTx(a, async (tx) => {
      const query = vi.spyOn(pg.Client.prototype, 'query');
      await expect(template(text).execute(tx)).rejects.toThrow(TenantTxRefusedError);
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
      await insertSample(tx, a.tenantId, code);
      expect((await settings(tx)).tenant).toBe(a.tenantId);
    });
    expect(await stored(code)).toEqual([a.tenantId]);
  });

  it('lets the server refuse a second statement, also without parameters', async () => {
    const code = newId();
    for (const second of ['COMMIT', 'SELECT 2']) {
      const call = db.withTenantTx(a, async (tx) => {
        await insertSample(tx, a.tenantId, code);
        await template(`SELECT 1; ${second}`).execute(tx);
      });
      await expect(call).rejects.toMatchObject({ code: '42601' });
    }
    expect(await stored(code)).toEqual([]);
  });

  it('refuses a function name that is more than a name', async () => {
    await db.withTenantTx(a, async (tx) => {
      const { fn } = tx;
      const query = (name: string) => tx.selectNoFrom(fn<string>(name, []).as('value')).execute();
      expect(await query('pg_catalog.current_database')).toEqual([{ value: scratch.name }]);
      await expect(query('current_user, version')).rejects.toThrow(TenantTxRefusedError);
      const sum = tx.selectNoFrom(fn.agg('sum(1), max', [sql.lit(1)]).as('value'));
      await expect(sum.execute()).rejects.toThrow(TenantTxRefusedError);
    });
  });

  it('stores a value with SQL in it as it is', async () => {
    const code = `'); DROP TABLE app.leak_sample; -- $1 ${newId()} \\ " \${x} set_config`;
    await db.withTenantTx(a, async (tx) => {
      const { id } = await insertSample(tx, a.tenantId, code);
      const found = await one(
        tx,
        sql<{ code: string }>`SELECT code FROM app.leak_sample WHERE id = ${id} AND code = ${code}`,
      );
      expect(found.code).toBe(code);
      const table = samplesOf(tx).selectFrom('app.leak_sample');
      const query = table.selectAll().where('code', '=', code);
      expect(await query.execute()).toHaveLength(1);
      // What another session could read in pg_stat_activity.
      expect(query.compile().sql).not.toContain('DROP');
    });
    expect(await stored(code)).toEqual([a.tenantId]);
  });

  it('counts the rows a statement changed', async () => {
    await db.withTenantTx(a, async (tx) => {
      const { code } = await insertSample(tx, a.tenantId);
      const table = samplesOf(tx).updateTable('app.leak_sample').set({ note: 'x' });
      const result = await table.where('code', '=', code).executeTakeFirst();
      expect(result.numUpdatedRows).toBe(1n);
    });
  });

  it('applies the plugins and schemas a package adds', async () => {
    const rows = await db.withTenantTx(a, (tx) =>
      tx
        .$extendTables<{ leak_sample: { tenant_id: string } }>()
        .withSchema('app')
        .withPlugin({
          transformQuery: ({ node }) => node,
          transformResult: ({ result }) =>
            Promise.resolve({ ...result, rows: [{ changed: true }] }),
        })
        .selectFrom('leak_sample')
        .selectAll()
        .execute(),
    );
    expect(rows).toEqual([{ changed: true }]);
  });
});

describe('ids', () => {
  it('newId is of the version PostgreSQL produces', async () => {
    const versions = await db.withTenantTx(a, (tx) =>
      one(
        tx,
        sql`SELECT uuid_extract_version(${newId()}::uuid) AS ours,
                   uuid_extract_version(uuidv7()) AS theirs`,
      ),
    );
    expect(versions).toEqual({ ours: 7, theirs: 7 });
  });
});

describe('close', () => {
  it('lets a running call finish and takes no new one', async () => {
    const closing = await openDb(scratch);
    const ctx = contextOf(closing, a.tenantId);
    const started = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const running = closing.withTenantTx(ctx, async (tx) => {
      started.resolve(undefined);
      await release.promise;
      return visibleTenants(tx);
    });
    await started.promise;
    const closed = Promise.all([closing.close(), closing.close()]);
    await expect(closing.withTenantTx(ctx, visibleTenants)).rejects.toThrow('closed');
    release.resolve(undefined);
    expect(await running).not.toEqual([]);
    await closed;
  });

  it('is refused inside a transaction of the same Db, which it would wait for', async () => {
    const code = newId();
    await db.withTenantTx(a, async (tx) => {
      await expect(db.close()).rejects.toThrow(TenantTxRefusedError);
      await insertSample(tx, a.tenantId, code);
    });
    expect(await stored(code)).toEqual([a.tenantId]);
    // It closed nothing, and another Db may be closed there.
    const other = await openDb(scratch);
    await db.withTenantTx(a, () => other.close());
  });
});

describe('a transaction of another Db inside an open one', () => {
  it('is an error, and the outer one is rolled back', async () => {
    const code = newId();
    const inner = vi.fn(() => Promise.resolve());
    const call = db.withTenantTx(a, async (tx) => {
      await insertSample(tx, a.tenantId, code);
      await single.withTenantTx(contextOf(single, a.tenantId), inner);
    });
    await expect(call).rejects.toThrow(NestedTenantTxError);
    expect(inner).not.toHaveBeenCalled();
    expect(await stored(code)).toEqual([]);
    // One after the other is fine.
    await db.withTenantTx(a, visibleTenants);
    await single.withTenantTx(contextOf(single, a.tenantId), visibleTenants);
  });
});

describe('a failure that never reaches the server', () => {
  const nested = (depth: number) => {
    let value: unknown = 1;
    for (let i = 0; i < depth; i++) value = [value];
    return value;
  };

  it.each<[string, () => unknown]>([
    ['a parameter that has no JSON', () => ({ a: 1n })],
    ['JSON nested too deep', () => ({ a: nested(20_000) })],
  ])('rolls everything back although it was caught: %s', async (_, value) => {
    const code = newId();
    const call = db.withTenantTx(a, async (tx) => {
      await insertSample(tx, a.tenantId, code);
      await sql`SELECT ${value()}::jsonb`.execute(tx).catch(() => undefined);
      return 'done';
    });
    const error: unknown = await call.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(TenantTxAbortedError);
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(await stored(code)).toEqual([]);
    // Uncaught, it is the callback's own error.
    const uncaught = db.withTenantTx(a, (tx) => sql`SELECT ${value()}::jsonb`.execute(tx));
    await expect(uncaught).rejects.toThrow(((error as Error).cause as Error).message);
    expect(await db.withTenantTx(a, visibleTenants)).not.toEqual([]);
  });
});

describe('a transaction that cannot begin', () => {
  it.each(['BEGIN', 'open_tenant_transaction'])(
    'destroys the connection and never runs the callback: %s fails',
    async (which) => {
      const ctx = contextOf(single, a.tenantId);
      const pid = await single.withTenantTx(ctx, pidOf);
      const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
      const failing: unknown = function (this: pg.Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text: string }).text;
        const broken = text.includes(which) && 'SELECT 1 / 0';
        return broken ? query.call(this, broken) : query.apply(this, args);
      };
      vi.spyOn(pg.Client.prototype, 'query').mockImplementation(failing as never);
      const fn = vi.fn(() => Promise.resolve());
      await expect(single.withTenantTx(ctx, fn)).rejects.toMatchObject({ code: '22012' });
      expect(fn).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      expect(await single.withTenantTx(ctx, pidOf)).not.toBe(pid);
    },
  );
});

describe('time limits', () => {
  it.each(['direct', 'pooler'] as const)(
    'end a long statement, keep the connection and let the next tenant in: %s',
    async (via) => {
      const limited = await openDb(scratch, { via, poolSize: 1, statementTimeoutMs: 100 });
      try {
        const code = newId();
        const pids: number[] = [];
        const call = limited.withTenantTx(contextOf(limited, a.tenantId), async (tx) => {
          await insertSample(tx, a.tenantId, code);
          pids.push(await pidOf(tx));
          await sql`SELECT pg_sleep(30)`.execute(tx);
        });
        const waiting = limited.withTenantTx(contextOf(limited, b.tenantId), async (tx) => {
          pids.push(await pidOf(tx));
          return visibleTenants(tx);
        });
        const error: unknown = await call.catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(TenantTxAbortedError);
        expect(error).toMatchObject({
          message: 'A statement was cancelled: it ran for longer than statementTimeoutMs',
          cause: { code: '57014' },
        });
        expect(new Set(await waiting)).toEqual(new Set([b.tenantId]));
        expect(await stored(code)).toEqual([]);
        // The ROLLBACK was confirmed.
        if (via === 'direct') expect(pids[1]).toBe(pids[0]);
      } finally {
        await limited.close();
      }
    },
  );

  it.each(['direct', 'pooler'] as const)(
    'end a callback that does nothing, drop the connection and let the next tenant in: %s',
    async (via) => {
      const limited = await openDb(scratch, { via, poolSize: 1, idleInTransactionTimeoutMs: 100 });
      try {
        const code = newId();
        const pids: number[] = [];
        let kept: TenantTx | undefined;
        const stuck = Promise.withResolvers<undefined>();
        const call = limited.withTenantTx(contextOf(limited, a.tenantId), async (tx) => {
          kept = tx;
          await insertSample(tx, a.tenantId, code);
          pids.push(await pidOf(tx));
          await stuck.promise;
        });
        const waiting = limited.withTenantTx(contextOf(limited, b.tenantId), async (tx) => {
          pids.push(await pidOf(tx));
          return visibleTenants(tx);
        });
        await expect(call).rejects.toThrow(TenantTxAbortedError);
        expect(new Set(await waiting)).toEqual(new Set([b.tenantId]));
        expect(await stored(code)).toEqual([]);
        expect(pids[1]).not.toBe(pids[0]);
        await expect(visibleTenants(kept as TenantTx)).rejects.toThrow(TenantTxClosedError);
        stuck.resolve(undefined);
      } finally {
        await limited.close();
      }
    },
  );

  it.each(['direct', 'pooler'] as const)(
    'end a transaction of many short statements, drop it and let the next tenant in: %s',
    async (via) => {
      const limited = await openDb(scratch, { via, poolSize: 1, transactionTimeoutMs: 200 });
      try {
        const code = newId();
        const pids: number[] = [];
        let statements = 0;
        const call = limited.withTenantTx(contextOf(limited, a.tenantId), async (tx) => {
          pids.push(await pidOf(tx));
          await insertSample(tx, a.tenantId, code);
          for (;;) {
            await sql`SELECT pg_sleep(0.01)`.execute(tx);
            statements++;
          }
        });
        const waiting = limited.withTenantTx(contextOf(limited, b.tenantId), async (tx) => {
          pids.push(await pidOf(tx));
          return visibleTenants(tx);
        });
        const error: unknown = await call.catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(TenantTxAbortedError);
        expect((error as Error).message).toMatch(/^The connection of the transaction was closed/);
        if (via === 'direct') expect(error).toMatchObject({ cause: { code: '25P04' } });
        expect(statements).toBeGreaterThan(5);
        expect(new Set(await waiting)).toEqual(new Set([b.tenantId]));
        expect(await stored(code)).toEqual([]);
        expect(pids[1]).not.toBe(pids[0]);
      } finally {
        await limited.close();
      }
    },
  );

  it.each(['direct', 'pooler'] as const)(
    'give their own error also while the transaction is being opened: %s',
    async (via) => {
      const limited = await openDb(scratch, { via, poolSize: 1, transactionTimeoutMs: 100 });
      const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
      const slow: unknown = function (this: pg.Client, ...args: unknown[]) {
        const text = (args[0] as { text?: string }).text ?? '';
        if (!text.includes('open_tenant_transaction')) return query.apply(this, args);
        return query.call(this, 'SELECT pg_sleep(30)');
      };
      try {
        vi.spyOn(pg.Client.prototype, 'query').mockImplementation(slow as never);
        const fn = vi.fn(() => Promise.resolve());
        await expect(limited.withTenantTx(contextOf(limited, a.tenantId), fn)).rejects.toThrow(
          TenantTxAbortedError,
        );
        expect(fn).not.toHaveBeenCalled();
        vi.restoreAllMocks();
        await limited.withTenantTx(contextOf(limited, a.tenantId), visibleTenants);
      } finally {
        vi.restoreAllMocks();
        await limited.close();
      }
    },
  );

  it('is no success either when the callback ignores that its connection is gone', async () => {
    const code = newId();
    const call = single.withTenantTx(contextOf(single, a.tenantId), async (tx) => {
      await insertSample(tx, a.tenantId, code);
      await kill(await pidOf(tx));
      await new Promise((resolve) => setTimeout(resolve, 50));
      return 'done';
    });
    // Nobody but the administrator knows why, so the message does not say.
    await expect(call).rejects.toThrow(
      new TenantTxAbortedError('The connection of the transaction was closed'),
    );
    expect(await stored(code)).toEqual([]);
  });

  it('are not blamed for a statement that somebody else cancelled', async () => {
    const call = single.withTenantTx(contextOf(single, a.tenantId), async (tx) => {
      const pid = await pidOf(tx);
      const sleeping = sql`SELECT pg_sleep(30)`.execute(tx);
      await vi.waitFor(async () => {
        const text = "SELECT FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'";
        expect((await superuser.query(text, [pid])).rowCount).toBe(1);
      });
      await superuser.query('SELECT pg_cancel_backend($1)', [pid]);
      await sleeping;
    });
    await expect(call).rejects.toThrow(new TenantTxAbortedError('A statement was cancelled'));
  });

  it('do not end a callback that keeps working for longer than both', async () => {
    const limits = { statementTimeoutMs: 200, idleInTransactionTimeoutMs: 200 };
    const limited = await openDb(scratch, limits);
    try {
      const code = newId();
      await limited.withTenantTx(contextOf(limited, a.tenantId), async (tx) => {
        for (let i = 0; i < 6; i++) await sql`SELECT pg_sleep(0.1)`.execute(tx);
        await insertSample(tx, a.tenantId, code);
      });
      expect(await stored(code)).toEqual([a.tenantId]);
    } finally {
      await limited.close();
    }
  });

  it('have defaults, and end with the transaction', async () => {
    const limits = () =>
      single.withTenantTx(contextOf(single, a.tenantId), (tx) =>
        one(
          tx,
          sql`SELECT current_setting('statement_timeout') AS statement,
                     current_setting('idle_in_transaction_session_timeout') AS idle,
                     current_setting('transaction_timeout') AS transaction`,
        ),
      );
    expect(await limits()).toEqual({ statement: '30s', idle: '5s', transaction: '1min' });
  });
});

describe('SQL text at run time', () => {
  const raw = `(SELECT 1)`;
  it.each<[string, (tx: TenantTx) => Promise<unknown>]>([
    ['sql.raw', (tx) => sql.raw('SELECT 1').execute(tx)],
    [
      'sql in an array',
      (tx) => sql`SELECT * FROM ${[sql].map((s) => s.raw(raw))[0]} AS t`.execute(tx),
    ],
    ['sql as an argument', (tx) => ((s: typeof sql) => sql`SELECT ${s.raw('1')}`.execute(tx))(sql)],
    [
      'Reflect.get',
      (tx) =>
        sql`SELECT ${(Reflect.get(sql, 'raw') as (text: string) => unknown)('1')}`.execute(tx),
    ],
    [
      'deep in a builder',
      (tx) =>
        samplesOf(tx)
          .selectFrom('app.leak_sample')
          .select(sql<string>`coalesce(${sql.join([sql`note`, sql.raw("'x'")])})`.as('x'))
          .execute(),
    ],
    [
      'behind a plugin',
      (tx) =>
        samplesOf(tx)
          .withSchema('app')
          .selectNoFrom(sql<number>`${sql.raw('1')}`.as('x'))
          .execute(),
    ],
  ])('is refused: %s', async (_, run) => {
    await db.withTenantTx(a, async (tx) => {
      await expect(run(tx)).rejects.toThrow(/never from sql\.raw/);
    });
  });

  it('leaves everything Kysely writes itself alone', async () => {
    const code = newId();
    await db.withTenantTx(a, async (tx) => {
      const { id } = await insertSample(tx, a.tenantId, code);
      const schema = samplesOf(tx);
      for (const x of [schema, schema.withSchema('app')]) {
        const table = x.selectFrom('app.leak_sample as s').where('s.id', '=', id);
        const ordered = table
          .select(['s.code', sql<number>`${1} + ${sql.lit(1)}`.as('two')])
          .orderBy('s.code', 'desc')
          .orderBy(sql`s.id`, 'asc')
          .orderBy('s.note', (order) => order.desc().nullsLast());
        expect(await ordered.execute()).toEqual([{ code, two: 2 }]);
        const joined = table
          .innerJoin('app.leak_sample as o', (join) => join.onTrue())
          .where(sql.ref('o.id'), '=', id)
          .where('s.code', 'in', sql<string>`(${sql.join([code, 'other'])})`)
          .select(sql.id('s', 'code').as('code'));
        expect(await joined.execute()).toEqual([{ code }]);
        const nested = table.select((eb) => [
          jsonArrayFrom(
            eb.selectFrom('app.leak_sample as i').select('i.code').where('i.id', '=', id),
          ).as('list'),
          jsonObjectFrom(
            eb
              .selectFrom('app.leak_sample as i')
              .select(sql<string>`i.code`.as('c'))
              .where('i.id', '=', id),
          ).as('object'),
        ]);
        expect(await nested.execute()).toEqual([{ list: [{ code }], object: { c: code } }]);
        const cte = x
          .with('mine', (w) =>
            w
              .selectFrom('app.leak_sample')
              .select(sql<string>`code`.as('code'))
              .where('id', '=', id),
          )
          .selectFrom('mine')
          .selectAll();
        expect(await cte.execute()).toEqual([{ code }]);
      }
      const merge = (then: 'delete' | 'nothing') => {
        const into = schema
          .mergeInto('app.leak_sample as t')
          .using('app.leak_sample as s', (join) =>
            join.onRef('t.id', '=', 's.id').on('s.id', '=', id),
          )
          .whenMatched();
        return (then === 'delete' ? into.thenDelete() : into.thenDoNothing()).executeTakeFirst();
      };
      expect((await merge('nothing')).numChangedRows).toBe(0n);
      expect((await merge('delete')).numChangedRows).toBe(1n);
    });
    expect(await stored(code)).toEqual([]);
  });

  it('may name a column or a table that only ends like a refused function', async () => {
    const owner = await scratch.connect('app_owner');
    await owner.query('CREATE TABLE app.asset_config (offset_config int, set_config_id int)');
    await owner.end();
    type Tables = { 'app.asset_config': { offset_config: number; set_config_id: number } };
    await db.withTenantTx(a, async (tx) => {
      const values = { offset_config: 1, set_config_id: 2 };
      await tx.$extendTables<Tables>().insertInto('app.asset_config').values(values).execute();
      const rows = await sql`SELECT offset_config, set_config_id FROM app.asset_config`.execute(tx);
      expect(rows.rows).toEqual([values]);
    });
  });
});
