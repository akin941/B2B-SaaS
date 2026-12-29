/**
 * The limits at the edges of both gates: a connection that goes silent at any stage, and a role
 * check while others hold locks. For each limit: that it strikes, and that it leaves the healthy
 * case alone.
 */
import { newId } from '@aibos/contracts';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createQueueDatabase, type AuthDb, type DbConfig } from '../src/bootstrap/index.ts';
import {
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxOutcomeUnknownError,
  type Db,
  type TenantTx,
} from '../src/index.ts';
import { localConnection, type ScratchDb } from '../src/test-support/index.ts';
import { configFor, createRealDatabase, PEOPLE, TENANTS } from './gate.ts';
import { silencing, type Lost } from './silence.ts';

let real: ScratchDb;
/** A pool: the cases that run side by side all look. */
let superuser: pg.Pool;
let owner: pg.Client;

/** A table both roles write, whose rows can make the COMMIT itself slow, or fail it. */
beforeAll(async () => {
  real = await createRealDatabase();
  superuser = new pg.Pool(localConnection({ role: 'superuser', database: real.name }));
  // Dropping the database ends what is left of it.
  superuser.on('error', () => undefined);
  owner = await real.connect('app_owner');
  await owner.query(`
    CREATE TABLE app.late (code text NOT NULL, seconds float8 NOT NULL);
    ALTER TABLE app.late ENABLE ROW LEVEL SECURITY;
    ALTER TABLE app.late FORCE ROW LEVEL SECURITY;
    CREATE POLICY not_negative ON app.late USING (seconds >= 0);
    GRANT SELECT, INSERT ON app.late TO app_runtime, app_auth;
    CREATE FUNCTION app.at_commit() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
      BEGIN
        PERFORM pg_catalog.pg_sleep(NEW.seconds);
        IF NEW.code LIKE 'refused %' THEN RAISE unique_violation; END IF;
        RETURN NULL;
      END $$;
    REVOKE ALL ON FUNCTION app.at_commit() FROM PUBLIC;
    CREATE CONSTRAINT TRIGGER at_commit AFTER INSERT ON app.late
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.at_commit()`);
});

afterAll(async () => {
  await Promise.all([owner.end(), superuser.end()]);
  await real.drop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Writes a row; `seconds` is what the COMMIT will take. Answers the backend. */
async function write(tx: TenantTx, code: string, seconds = 0): Promise<number> {
  const insert = sql`INSERT INTO app.late (code, seconds) VALUES (${code}, ${seconds})`;
  await insert.execute(tx);
  const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(tx);
  return rows[0]?.pid ?? 0;
}

const isStored = async (code: string): Promise<boolean> =>
  (await superuser.query('SELECT FROM app.late WHERE code = $1', [code])).rowCount === 1;

/** Sessions of the two roles that wait for a lock or have a transaction open. */
async function busyBackends(): Promise<number> {
  const { rowCount } = await superuser.query(
    `SELECT FROM pg_stat_activity
     WHERE datname = current_database() AND usename IN ('app_runtime', 'app_auth')
       AND (state <> 'idle' OR wait_event_type = 'Lock')`,
  );
  return rowCount ?? 0;
}

const errorOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (reason: unknown) => reason,
  );

/** The error, and for how long it was waited for. Generous: only a wait without end must fail. */
async function within(limitMs: number, work: Promise<unknown>): Promise<unknown> {
  const started = performance.now();
  const error = await errorOf(work);
  expect(performance.now() - started).toBeLessThan(limitMs + 6_000);
  return error;
}

const NO_CONNECTION = { name: 'DbCheckError', check: 'connection' };
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Both gates, straight to the server and through the pooler. A case runs side by side for all. */
const WAYS = [TENANTS, PEOPLE].flatMap((gate) =>
  (['direct', 'pooler'] as const).map((via) => ({ ...gate, via, name: `${gate.kind}, ${via}` })),
);
type Way = (typeof WAYS)[number];

const LIMITS = {
  poolSize: 1,
  statementTimeoutMs: 500,
  idleInTransactionTimeoutMs: 500,
  transactionTimeoutMs: 2_000,
  answerTimeoutMs: 1_000,
};

/** A gate behind a proxy of its own, with one connection. */
async function throughProxy(way: Way, config: Partial<DbConfig> = {}) {
  const proxy = await silencing(configFor(real.name, way));
  const start = () => way.open({ ...proxy.config, ...LIMITS, ...config });
  return { ...way, proxy, start };
}
const everyWay = async (config: Partial<DbConfig> = {}) => {
  const opened = [];
  for (const way of WAYS) {
    const connected = await throughProxy(way, config);
    opened.push({ ...connected, db: await connected.start() });
  }
  return opened;
};

/** The server heard of nothing, and still leaves no transaction open. */
const noneLeft = () =>
  vi.waitFor(async () => {
    expect(await busyBackends()).toBe(0);
  }, 10_000);

describe('a connection that goes silent', () => {
  // One pool of one connection for all cases: each shows that the one before was recovered from.
  let ways: Awaited<ReturnType<typeof everyWay>>;
  beforeAll(async () => {
    ways = await everyWay();
  });
  afterAll(async () => {
    await Promise.all(ways.map(({ db }) => db.close()));
    for (const { proxy } of ways) proxy.close();
  });

  const mine = new Error('mine');
  const noTransaction = (error: unknown) => {
    expect(error).toMatchObject(NO_CONNECTION);
  };
  interface Stage {
    readonly stage: string;
    readonly text: (opener: string) => string;
    readonly limitMs: number;
    readonly called: boolean;
    readonly isRight: (error: unknown) => void;
  }
  const STAGES: Stage[] = [
    {
      stage: 'BEGIN',
      text: () => 'SET LOCAL search_path',
      limitMs: 1_000,
      called: false,
      isRight: noTransaction,
    },
    {
      stage: 'the opener',
      text: (opener) => opener.replace(/\(.*/, '('),
      limitMs: 1_000,
      called: false,
      isRight: noTransaction,
    },
    {
      stage: 'a statement',
      text: () => 'INSERT INTO app.late',
      limitMs: 1_500,
      called: true,
      isRight: (error) => {
        expect(error).toBeInstanceOf(TenantTxAbortedError);
        expect((error as Error).message).toBe(
          'The connection of the transaction was closed: the server did not answer in time',
        );
      },
    },
    {
      stage: 'COMMIT',
      text: () => 'COMMIT',
      limitMs: 3_000,
      called: true,
      isRight: (error) => {
        expect(error).toBeInstanceOf(TenantTxOutcomeUnknownError);
        // Whoever handles that one takes it for a rollback.
        expect(error).not.toBeInstanceOf(TenantTxAbortedError);
      },
    },
    {
      stage: 'ROLLBACK',
      text: () => 'ROLLBACK',
      limitMs: 1_000,
      called: true,
      isRight: (error) => {
        expect(error).toBe(mine);
      },
    },
  ];

  it.each(
    STAGES.flatMap((stage) =>
      (['request', 'answer'] as const).map((lost): Stage & { lost: Lost } => ({ ...stage, lost })),
    ),
  )('at $stage, the $lost lost', async ({ stage, text, limitMs, called, isRight, lost }) => {
    await Promise.all(
      ways.map(async ({ name, via, opener, inside, db, proxy }) => {
        const before = await inside(db, (tx) => write(tx, newId()));
        const code = newId();
        const fn = vi.fn(async (tx: TenantTx) => {
          await write(tx, code);
          if (stage === 'ROLLBACK') throw mine;
        });
        proxy.silenceAt(text(opener), lost);
        const call = within(limitMs, inside(db, fn));
        // In line for the only place: it must not get the connection that is not safe to use.
        const next = inside(db, (tx) => write(tx, newId()));
        isRight(await call);
        expect(fn, name).toHaveBeenCalledTimes(called ? 1 : 0);
        // Closed, not only forgotten, and never used again.
        await proxy.dropped();
        const after = await next;
        if (via === 'direct') expect(after, name).not.toBe(before);
        // The one case in which it was committed, and the caller was told that nobody knows.
        expect(await isStored(code), name).toBe(stage === 'COMMIT' && lost === 'answer');
      }),
    );
    await noneLeft();
  });

  // Told, not silent: the same answers, only sooner.
  it.each(
    STAGES.flatMap(({ stage, text }) =>
      (['reset', 'closed'] as const).map((how) => ({ stage, text, how })),
    ),
  )('or is $how at $stage says the same of what is known', async ({ stage, text, how }) => {
    await Promise.all(
      ways.map(async ({ name, opener, inside, db, proxy }) => {
        await inside(db);
        const code = newId();
        const fn = vi.fn(async (tx: TenantTx) => {
          await write(tx, code);
          if (stage === 'ROLLBACK') throw mine;
        });
        proxy.breakAt(text(opener), how);
        const error = await within(0, inside(db, fn));
        if (stage === 'BEGIN' || stage === 'the opener') {
          expect(error, name).toMatchObject(NO_CONNECTION);
          expect(fn, name).not.toHaveBeenCalled();
        } else if (stage === 'ROLLBACK') {
          expect(error, name).toBe(mine);
        } else {
          const type = stage === 'COMMIT' ? TenantTxOutcomeUnknownError : TenantTxAbortedError;
          expect(error, name).toBeInstanceOf(type);
          // Why the connection was lost is not lost with it.
          const { cause } = error as Error;
          expect(cause, name).toBeInstanceOf(Error);
          if (how === 'reset') expect(cause, name).toMatchObject({ code: 'ECONNRESET' });
        }
        await inside(db);
        expect(await isStored(code), name).toBe(false);
      }),
    );
    await noneLeft();
  });

  it('while the callback runs no statement and never ends', async () => {
    await Promise.all(
      ways.map(async ({ name, inside, db, proxy }) => {
        let kept: TenantTx | undefined;
        const stuck = inside(db, async (tx) => {
          kept = tx;
          await write(tx, newId());
          proxy.silence();
          return new Promise(() => undefined);
        });
        expect(await within(1_500, stuck), name).toBeInstanceOf(TenantTxAbortedError);
        await expect(write(kept as TenantTx, newId())).rejects.toThrow(TenantTxClosedError);
        await inside(db);
      }),
    );
    await noneLeft();
  });

  it('fails every statement in line with the first, also for a callback that hides it', async () => {
    await Promise.all(
      ways.map(async ({ name, inside, db, proxy }) => {
        const code = newId();
        let closed = false;
        const call = inside(db, async (tx) => {
          await write(tx, code);
          proxy.silence();
          await Promise.allSettled(Array.from({ length: 20 }, () => write(tx, newId())));
          // Not only when the callback ends: the server may still hear that, and free the locks.
          await proxy.dropped();
          closed = true;
        });
        expect(await within(1_500, call), name).toBeInstanceOf(TenantTxAbortedError);
        expect(closed, name).toBe(true);
        expect(await isStored(code), name).toBe(false);
        await inside(db);
      }),
    );
    await noneLeft();
  });

  // Each takes the check's fixed limit of 5 seconds.
  it('anywhere in the repeated role check fails the call and no later one', async () => {
    const texts = ['SET LOCAL lock_timeout', 'server_version_num', 'reachable(oid)', 'ROLLBACK'];
    const opened = [];
    for (const text of texts) {
      for (const way of await everyWay({ recheckIntervalMs: 1 })) opened.push({ ...way, text });
    }
    await Promise.all(
      opened.map(async ({ name, text, inside, db, proxy }) => {
        await later(5);
        const fn = vi.fn(() => Promise.resolve());
        proxy.silenceAt(text, 'answer');
        expect(await within(5_000, inside(db, fn)), `${name}, ${text}`).toMatchObject(
          NO_CONNECTION,
        );
        expect(fn).not.toHaveBeenCalled();
        await proxy.dropped();
        await inside(db, fn);
        await db.ping();
        await db.close();
      }),
    );
    await noneLeft();
    for (const { proxy } of opened) proxy.close();
  });

  it('at start-up leaves no Db', async () => {
    const texts = ['reachable(oid)', 'app.start_up_probe', 'SET LOCAL search_path'];
    await Promise.all(
      WAYS.filter(({ via }) => via === 'direct').flatMap((way) =>
        [...texts, `SELECT ${way.opener.replace(/\(.*/, '(')}`].map(async (text) => {
          const { proxy, start } = await throughProxy(way);
          proxy.silenceAt(text, 'answer');
          expect(await within(5_000, start()), text).toMatchObject(NO_CONNECTION);
          await proxy.dropped();
          await (await start()).close();
          proxy.close();
        }),
      ),
    );
  });
});

describe.each([TENANTS, PEOPLE])('a connection of a $kind', ({ role, open, inside }) => {
  it('whose closing nobody answers holds up neither the next call nor close()', async () => {
    const proxy = await silencing(configFor(real.name, { role, via: 'direct' }));
    const db = await open({ ...proxy.config, poolSize: 1 });
    proxy.ignoreClosing();
    // The server refuses the COMMIT, and the gate drops the connection with nothing running on it.
    const refused = () => {
      const { promise: started, resolve } = Promise.withResolvers<undefined>();
      const work = async (tx: TenantTx) => {
        resolve(undefined);
        await write(tx, `refused ${newId()}`);
      };
      return { started, error: errorOf(inside(db, work)) };
    };
    const first = refused();
    // In line for the only place.
    expect(await within(0, inside(db))).toBeUndefined();
    expect(await first.error).toMatchObject({ code: '23505' });
    const last = refused();
    await last.started;
    expect(await within(0, db.close())).toBeUndefined();
    expect(await last.error).toMatchObject({ code: '23505' });
    proxy.close();
  });

  it.each([
    ['answered', true],
    ['never answered', false],
  ])('in use at close() still commits, and close() ends: closing %s', async (_, answered) => {
    const proxy = await silencing(configFor(real.name, { role, via: 'direct' }));
    const db = await open({ ...proxy.config, poolSize: 1 });
    const code = newId();
    const { promise: started, resolve: start } = Promise.withResolvers<undefined>();
    const { promise: goOn, resolve: finish } = Promise.withResolvers<undefined>();
    const running = inside(db, async (tx) => {
      await write(tx, code);
      start(undefined);
      await goOn;
    });
    await started;
    if (!answered) proxy.ignoreClosing();
    const closed = within(0, db.close());
    finish(undefined);
    await running;
    expect(await closed).toBeUndefined();
    expect(await isStored(code)).toBe(true);
    proxy.close();
  });

  it.each<[string, string, number | undefined, string]>([
    ['ended by an administrator', 'pg_terminate_backend', undefined, '57P01'],
    ['ended by the limit for the transaction', '', 1_000, '25P04'],
  ])('%s during the COMMIT leaves the outcome unknown', async (_, end, limitMs, code) => {
    const config = { ...configFor(real.name, { role, via: 'direct' }), poolSize: 1 };
    const db = await open(limitMs ? { ...config, transactionTimeoutMs: limitMs } : config);
    try {
      const { call, pid } = await committing(db);
      if (end) await superuser.query(`SELECT ${end}($1)`, [pid]);
      const error = await call;
      expect(error).toBeInstanceOf(TenantTxOutcomeUnknownError);
      expect(error).toMatchObject({ cause: { code } });
    } finally {
      await db.close();
    }
  });

  /** A COMMIT that the server is busy with. */
  async function committing(db: Db | AuthDb, stored = newId()) {
    let pid = 0;
    const call = errorOf(inside(db, async (tx) => (pid = await write(tx, stored, 30))));
    await vi.waitFor(async () => {
      const text = "SELECT FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'";
      expect((await superuser.query(text, [pid])).rowCount).toBe(1);
    });
    return { call, pid };
  }

  it('ended by an administrator during a statement committed nothing', async () => {
    const db = await open(configFor(real.name, { role, via: 'direct' }));
    try {
      const call = inside(db, async (tx) => {
        const pid = await write(tx, newId());
        await superuser.query('SELECT pg_terminate_backend($1)', [pid]);
        await sql`SELECT pg_sleep(30)`.execute(tx);
      });
      expect(await within(0, call)).toBeInstanceOf(TenantTxAbortedError);
    } finally {
      await db.close();
    }
  });

  it('whose COMMIT the server cancels has committed nothing, and says so', async () => {
    const db = await open(configFor(real.name, { role, via: 'direct' }));
    try {
      const stored = newId();
      const { call, pid } = await committing(db, stored);
      await superuser.query('SELECT pg_cancel_backend($1)', [pid]);
      const error = await call;
      expect(error).toBeInstanceOf(TenantTxAbortedError);
      expect(error).toMatchObject({ cause: { code: '57014' } });
      expect(await isStored(stored)).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('is not struck because this process was busy when the answer came', async () => {
    const limits = { statementTimeoutMs: 100, answerTimeoutMs: 200 };
    const config = { ...configFor(real.name, { role, via: 'direct' }), poolSize: 1 };
    const db = await open({ ...config, ...limits });
    try {
      const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
      const busy: unknown = function (this: pg.Client, ...args: unknown[]) {
        const answer = query.apply(this, args);
        // After the limit began to count, and before anything can be read.
        queueMicrotask(() => {
          const until = performance.now() + 600;
          while (performance.now() < until);
        });
        return answer;
      };
      const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(busy as never);
      await inside(db);
      // BEGIN and the opener, which have the shortest limit, and COMMIT.
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      vi.restoreAllMocks();
      await db.close();
    }
  });
});

it('a healthy transaction may take as long as the server allows it', async () => {
  await Promise.all(
    WAYS.map(async (way) => {
      // A statement, a pause and the COMMIT, each several times what the gate allows for an answer;
      // the COMMIT also longer than the server allows a statement.
      const limits = { answerTimeoutMs: 300, statementTimeoutMs: 1_500 };
      const db = await way.open({ ...configFor(real.name, way), ...limits });
      try {
        const code = newId();
        await way.inside(db, async (tx) => {
          await sql`SELECT pg_sleep(1)`.execute(tx);
          await later(1_000);
          await write(tx, code, 2.5);
        });
        expect(await isStored(code), way.name).toBe(true);
      } finally {
        await db.close();
      }
    }),
  );
});

describe('the role check and locks', () => {
  // Every table whose policies a check reads.
  const TABLES = `app.membership, app.tenant, app.app_user, pgboss.job_common, pgboss.job,
    pgboss.queue, pgboss.subscription, pgboss.version, pgboss.instance, pgboss.job_dependency`;
  let ways: (Way & { config: DbConfig; db: Db | AuthDb })[];
  beforeAll(async () => {
    ways = [];
    for (const way of WAYS) {
      const config = { ...configFor(real.name, way), poolSize: 1, recheckIntervalMs: 1 };
      ways.push({ ...way, config, db: await way.open(config) });
    }
  });
  afterAll(async () => {
    await Promise.all(ways.map(({ db }) => db.close()));
  });
  /** Both ways into each gate, each with a role check that is due. */
  const calls = async () => {
    await later(2);
    await Promise.all(ways.map(({ inside, db }) => inside(db)));
    await later(2);
    await Promise.all(ways.map(({ db }) => db.ping()));
  };

  /** While another session holds `lock` in a transaction. */
  async function holding(who: pg.Client, lock: string, work: () => Promise<void>) {
    await who.query(`BEGIN; ${lock}`);
    try {
      await work();
    } finally {
      await who.query('COMMIT');
    }
  }

  it('do not meet on a table: every call goes on, for as long as the lock is held', async () => {
    await holding(owner, `LOCK TABLE ${TABLES} IN ACCESS EXCLUSIVE MODE`, async () => {
      // Longer than every limit of the check.
      const until = performance.now() + 6_000;
      let rounds = 0;
      while (performance.now() < until) {
        await calls();
        rounds++;
        await later(50);
      }
      expect(rounds).toBeGreaterThan(5);
      // A new process starts too, and other tables can be worked on.
      for (const { open, inside, config } of ways) {
        const fresh = await open(config);
        await inside(fresh, (tx) => write(tx, newId()));
        await fresh.close();
      }
      const queue = await createQueueDatabase(
        configFor(real.name, { role: 'app_queue', via: 'direct' }),
      );
      await queue.close();
      await noneLeft();
    });
    await calls();
  });

  it('a table that a migration leaves open is refused as soon as that is committed', async () => {
    try {
      await holding(owner, 'ALTER TABLE app.membership DISABLE ROW LEVEL SECURITY', calls);
      for (const { name, open, inside, db, config } of ways) {
        for (const call of [() => inside(db), () => db.ping(), () => open(config)]) {
          await later(2);
          const error = await errorOf(call());
          expect(error, name).toMatchObject({ name: 'DbCheckError', check: 'role' });
          expect((error as Error).message).toContain('rls-disabled [app.membership]');
        }
      }
    } finally {
      await owner.query('ALTER TABLE app.membership ENABLE ROW LEVEL SECURITY');
    }
    await calls();
  });

  it.each([TENANTS, PEOPLE])(
    'a role of a $kind that has become wrong is refused within one interval, locked or not',
    async ({ role, open, inside }) => {
      const intervalMs = 1_500;
      const opener = (role === 'app_runtime' ? PEOPLE : TENANTS).opener;
      const config = configFor(real.name, { role, via: 'direct' });
      const db = await open({ ...config, poolSize: 1, recheckIntervalMs: intervalMs });
      try {
        const lock = `LOCK TABLE ${TABLES} IN ACCESS EXCLUSIVE MODE`;
        await holding(owner, lock, async () => {
          await superuser.query(`GRANT EXECUTE ON FUNCTION ${opener} TO ${role}`);
          await later(intervalMs);
          expect(await errorOf(inside(db))).toMatchObject({ check: 'role' });
        });
        expect(await errorOf(inside(db))).toMatchObject({ check: 'role' });
        expect(await errorOf(db.ping())).toMatchObject({ check: 'role' });
      } finally {
        await superuser.query(`REVOKE EXECUTE ON FUNCTION ${opener} FROM ${role}`);
        await inside(db);
        await db.close();
      }
    },
  );

  // No migration locks a catalog: this is what is left of a check that cannot be finished.
  it('a check that the locked catalog holds up is a failed one, and leaves no backend', async () => {
    const locked = { ...NO_CONNECTION, message: 'Database check "connection" failed: 55P03' };
    const admin = await real.connect('superuser');
    await holding(admin, 'LOCK TABLE pg_catalog.pg_policy IN ACCESS EXCLUSIVE MODE', async () => {
      const fn = vi.fn(() => Promise.resolve());
      await Promise.all(
        ways.map(async ({ name, open, inside, db, config }) => {
          for (const call of [() => inside(db, fn), () => db.ping(), () => open(config)]) {
            expect(await errorOf(call()), name).toMatchObject(locked);
          }
        }),
      );
      expect(fn).not.toHaveBeenCalled();
      await noneLeft();
    });
    await admin.end();
    await calls();
  });
});

describe('the policies the role check reads', () => {
  it('may be written in any way, and only `true` alone is refused', async () => {
    const own = await createRealDatabase();
    const admin = await own.connect('app_owner');
    const check = async () => {
      const db = await errorOf(
        TENANTS.open(configFor(own.name, { via: 'direct' })).then((opened) => opened.close()),
      );
      return db === undefined ? 'passed' : (db as Error).message;
    };
    try {
      const expressions = [
        ...['id IS NOT NULL', 'tenant IS NOT NULL', '(SELECT true)', '1 = 1', 'NULL', 'false'],
        ...['EXISTS (SELECT FROM app.membership m WHERE m.tenant_id = tenant.id)'],
        ...["current_user = 'x'", "'{VAR ' = 'x'", "current_setting('app.x', true) = 'y'"],
      ];
      for (const [i, expression] of expressions.entries()) {
        const name = `kind_${String(i)}`;
        await admin.query(`CREATE POLICY ${name} ON app.tenant USING (${expression})
                           WITH CHECK (${expression})`);
      }
      expect(await check()).toBe('passed');
      await admin.query('CREATE POLICY open ON app.tenant FOR SELECT USING (true)');
      expect(await check()).toContain('open-policy [open on app.tenant for SELECT]');
    } finally {
      await admin.end();
      await own.drop();
    }
  });

  // What the check relies on where it does not recognise a column: an error, never a pass.
  it('cannot be read without their table where there is a column', async () => {
    const text = `SELECT pg_get_expr(polqual, 0) FROM pg_policy
                  WHERE polrelid = 'app.membership'::regclass AND polqual IS NOT NULL`;
    await expect(superuser.query(text)).rejects.toThrow('expression contains variables');
  });
});
