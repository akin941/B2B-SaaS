/** A real worker on a real queue: what is done once, what is tried again and what is given up. */
import { newId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb } from '@aibos/db/bootstrap';
import { buildTwoTenantFixture } from '@aibos/testing';
import { sql } from 'kysely';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineConsumer, publishEvent, type Consumer } from '../src/index.ts';
import { attemptLimitMs, startWorker } from '../src/worker/index.ts';
import { cuttingProxy } from './support/cutting-proxy.ts';
import {
  addEffect,
  configFor,
  contextOf,
  LIMITS,
  makeQueue,
  Noted,
  openDatabase,
  openPools,
  people,
  runWorker,
  until,
  type Pools,
  type RunningWorker,
  type TestDatabase,
} from './support/world.ts';

const { acme, borea, member, boreaMember } = people(buildTwoTenantFixture());
const NAME = 'sample.worked';
let database: TestDatabase;
let pools: Pools;
const running: RunningWorker[] = [];

beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, NAME);
  pools = await openPools(database.name);
});
afterAll(async () => {
  await pools.close();
  await database.drop();
});
beforeEach(async () => {
  await database.admin.query(
    `DELETE FROM pgboss.job;
     UPDATE pgboss.queue SET retry_limit = 8, retry_delay = 5 WHERE name = '${NAME}'`,
  );
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((worker) => worker.stop()));
});

type Handle = (tx: TenantTx, ctx: TenantContext, payload: { nodeId: string }) => Promise<void>;
const consumerOf = (handle: Handle): Consumer =>
  defineConsumer({ name: NAME, event: Noted, handle });
const effectOnce: Handle = async (tx, ctx, { nodeId }) => {
  await addEffect(tx, ctx, nodeId);
};

async function run(handle: Handle, on: Pick<Pools, 'db' | 'queue'> = pools) {
  const worker = await runWorker(on, [consumerOf(handle)]);
  running.push(worker);
  return worker;
}

async function publish(tenantId: string, nodeId: string = newId()) {
  const ctx = contextOf(pools.db, tenantId, tenantId === acme ? member : boreaMember);
  const eventId = await pools.db.withTenantTx(ctx, (tx) =>
    publishEvent(tx, ctx, Noted, { nodeId }),
  );
  return { eventId, nodeId };
}

interface JobRow {
  id: string;
  name: string;
  state: string;
  retry_count: number;
  output: unknown;
  wait: number;
}
const jobs = async (eventId: string) =>
  (
    await database.admin.query<JobRow>(
      `SELECT id, name, state::text, retry_count, output,
              extract(epoch FROM start_after - now())::float8 AS wait
       FROM pgboss.job WHERE data ->> 'eventId' = $1 ORDER BY name DESC, id`,
      [eventId],
    )
  ).rows;
const inState = (eventId: string, state: string) => async () =>
  (await jobs(eventId)).some((job) => job.name === NAME && job.state === state);
const effects = async (nodeId: string) =>
  (
    await database.admin.query('SELECT FROM app.org_node WHERE name LIKE $1', [
      `effect ${nodeId} %`,
    ])
  ).rows.length;
const markers = async (eventId: string) =>
  (await database.admin.query('SELECT FROM app.processed_event WHERE event_id = $1', [eventId]))
    .rows.length;

describe('two tenants and one worker', () => {
  it('gives each handler its own tenant, also after one that failed', async () => {
    const seen: { tenantId: string; visible: string[]; person: string | undefined }[] = [];
    // The first attempt for the first tenant fails, after it has written and after a failed statement.
    let failed = false;
    await database.admin.query(`UPDATE pgboss.queue SET retry_delay = 0 WHERE name = '${NAME}'`);
    const events = [
      await publish(acme),
      await publish(borea),
      await publish(acme),
      await publish(borea),
    ];
    const worker = await run(async (tx, ctx, { nodeId }) => {
      // No condition: row-level security alone decides what comes back.
      const { rows } = await sql<{ tenant_id: string }>`
        SELECT DISTINCT tenant_id FROM app.org_node`.execute(tx);
      const person = ctx.actor.type === 'human' ? ctx.actor.userId : undefined;
      seen.push({ tenantId: ctx.tenantId, visible: rows.map((row) => row.tenant_id), person });
      await addEffect(tx, ctx, nodeId);
      if (!failed) {
        failed = true;
        await sql`SELECT 1 / 0`.execute(tx);
      }
    });
    for (const { eventId } of events) await until('done', inState(eventId, 'completed'));
    expect(seen).toHaveLength(5);
    expect(seen.map(({ tenantId }) => tenantId).sort()).toEqual(
      [acme, acme, acme, borea, borea].sort(),
    );
    for (const { tenantId, visible, person } of seen) {
      expect(visible).toEqual([tenantId]);
      expect(person).toBe((tenantId === acme ? member : boreaMember).userId);
    }
    for (const { nodeId } of events) expect(await effects(nodeId)).toBe(1);
    expect(worker.entries).toMatchObject([
      { event: 'job-failed', reason: 'handler-failed', attempt: 1 },
    ]);
  });
});

/** The same event as another job, as a redelivery whose first job is gone would be. */
const again = (eventId: string) =>
  database.admin.query(
    `INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, dead_letter)
     SELECT name, data, retry_limit, retry_delay, dead_letter FROM pgboss.job
     WHERE data ->> 'eventId' = $1 LIMIT 1`,
    [eventId],
  );
const allCompleted = (eventId: string, count: number) => async () => {
  const found = await jobs(eventId);
  return found.length === count && found.every(({ state }) => state === 'completed');
};

describe('one event, one effect', () => {
  it('when it is delivered twice, one after the other', async () => {
    let calls = 0;
    await run(async (...args) => {
      calls += 1;
      await effectOnce(...args);
    });
    const { eventId, nodeId } = await publish(acme);
    await until('done', allCompleted(eventId, 1));
    await again(eventId);
    await until('done again', allCompleted(eventId, 2));
    expect([calls, await effects(nodeId), await markers(eventId)]).toEqual([1, 1, 1]);
  });

  it('when two workers have it at the same moment', async () => {
    const { eventId, nodeId } = await publish(acme);
    await again(eventId);
    const second = await openPools(database.name);
    let calls = 0;
    const slow: Handle = async (tx, ctx, { nodeId }) => {
      calls += 1;
      await addEffect(tx, ctx, nodeId);
      // Until the other one waits for the marker of this transaction.
      await until('the other worker waits', async () => {
        const { rows } = await database.admin.query(
          `SELECT FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event = 'transactionid' AND query LIKE '%processed_event%'`,
        );
        await sql`SELECT 1`.execute(tx);
        return rows.length > 0;
      });
    };
    try {
      const workers = [await run(slow), await run(slow, second)];
      await until('both are done', allCompleted(eventId, 2));
      expect([calls, await effects(nodeId), await markers(eventId)]).toEqual([1, 1, 1]);
      expect(workers.flatMap(({ entries }) => entries)).toEqual([]);
    } finally {
      await Promise.all(running.splice(0).map((worker) => worker.stop()));
      await second.close();
    }
  });

  it('for each consumer of it', async () => {
    const other = defineConsumer({ name: 'sample.other', event: Noted, handle: effectOnce });
    await makeQueue(database, other.name);
    const { eventId, nodeId } = await publish(acme);
    const worker = await runWorker(pools, [consumerOf(effectOnce), other]);
    running.push(worker);
    await until('both consumers are done', allCompleted(eventId, 2));
    expect([await effects(nodeId), await markers(eventId)]).toEqual([2, 2]);
    await database.owner.query(`DELETE FROM pgboss.subscription WHERE name = 'sample.other'`);
  });
});

describe('a job that fails', () => {
  it('is tried again later, then dead-lettered, while others go on', async () => {
    await database.admin.query(
      `UPDATE pgboss.queue SET retry_limit = 2, retry_delay = 0 WHERE name = '${NAME}'`,
    );
    const poison = await publish(acme);
    let attempts = 0;
    const worker = await run(async (tx, ctx, { nodeId }) => {
      await addEffect(tx, ctx, nodeId);
      if (nodeId !== poison.nodeId) return;
      attempts += 1;
      throw new Error(`a private word of ${nodeId}`);
    });
    const others = [await publish(borea), await publish(acme)];
    for (const { eventId } of others) await until('others are done', inState(eventId, 'completed'));
    await until('it is given up', inState(poison.eventId, 'failed'));
    expect(attempts).toBe(3);
    expect(await effects(poison.nodeId)).toBe(0);
    expect(await markers(poison.eventId)).toBe(0);
    expect(await jobs(poison.eventId)).toMatchObject([
      { name: NAME, state: 'failed', retry_count: 2, output: { reason: 'handler-failed' } },
      { name: 'dead_letter', state: 'created' },
    ]);
    expect(worker.entries.map(({ event, attempt }) => [event, attempt])).toEqual([
      ...[
        ['job-failed', 1],
        ['job-failed', 2],
        ['job-dead-lettered', 3],
      ],
    ]);
    const { rows } = await database.admin.query(
      `SELECT to_jsonb(j)::text AS job FROM pgboss.job j`,
    );
    expect(JSON.stringify([worker.entries, rows])).not.toContain('private');
  });

  it('can be put back by hand as README.md says, and has its effect once', async () => {
    const readme = readFileSync(resolve(import.meta.dirname, '../README.md'), 'utf8');
    const statement = /```sql\n(WITH taken[\s\S]*?)```/.exec(readme)?.[1] ?? '';
    await database.admin.query(`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = '${NAME}'`);
    let broken = true;
    await run(async (...args) => {
      if (broken) throw new Error('no');
      await effectOnce(...args);
    });
    const { eventId, nodeId } = await publish(acme);
    const dead = async () => (await jobs(eventId)).find(({ name }) => name === 'dead_letter');
    await until('it is given up', async () => (await dead()) !== undefined);
    broken = false;
    const putBack = async () =>
      database.owner.query(statement.replace(":'id'", `'${(await dead())?.id ?? ''}'`));
    // Without its queue it stays where it is.
    await database.admin.query(
      `UPDATE pgboss.job SET source_name = 'gone' WHERE name = 'dead_letter'`,
    );
    await expect(putBack()).rejects.toMatchObject({ code: '23502' });
    await database.admin.query(
      `UPDATE pgboss.job SET source_name = '${NAME}' WHERE name = 'dead_letter'`,
    );
    expect((await putBack()).rowCount).toBe(1);
    await until('it is done', inState(eventId, 'completed'));
    expect(await dead()).toBeUndefined();
    expect([await effects(nodeId), await markers(eventId)]).toEqual([1, 1]);
  });

  it('waits longer each time, and not a fixed time', async () => {
    const { eventId } = await publish(acme);
    await run(() => Promise.reject(new Error('no')));
    await until('it failed once', inState(eventId, 'retry'));
    const [first] = await jobs(eventId);
    // 5 seconds to twice that, by chance; the next time twice as long.
    expect(first?.wait).toBeGreaterThan(3);
    expect(first?.wait).toBeLessThanOrEqual(10);
    await database.admin.query('UPDATE pgboss.job SET start_after = now()');
    await until(
      'it failed twice',
      async () =>
        (await jobs(eventId))[0]?.retry_count === 1 && (await inState(eventId, 'retry')()),
    );
    const [second] = await jobs(eventId);
    expect(second?.wait).toBeGreaterThan(8);
    expect(second?.wait).toBeLessThanOrEqual(20);
  });

  it('is given up also when its handler never ends', async () => {
    const { eventId, nodeId } = await publish(acme);
    const worker = await run(async (tx, ctx, { nodeId: id }) => {
      if (id !== nodeId) return;
      await addEffect(tx, ctx, id);
      await new Promise(() => undefined);
    });
    await until('it failed', inState(eventId, 'retry'), 20_000);
    expect(await effects(nodeId)).toBe(0);
    // The worker is not stuck behind it.
    const next = await publish(borea);
    await until('the next one is done', inState(next.eventId, 'completed'));
    expect(worker.entries).toMatchObject([{ event: 'job-failed', error: 'TenantTxAbortedError' }]);
  });

  it('of a member who has left since it was published is refused', async () => {
    const { eventId, nodeId } = await publish(acme);
    const status = (value: string) =>
      database.admin.query('UPDATE app.membership SET status = $1 WHERE id = $2', [
        value,
        member.membershipId,
      ]);
    await status('inactive');
    try {
      const worker = await run(effectOnce);
      await until('it is refused', inState(eventId, 'failed'));
      expect(worker.entries).toMatchObject([
        { event: 'job-rejected', reason: 'membership-inactive' },
      ]);
      expect(await effects(nodeId)).toBe(0);
    } finally {
      await status('active');
    }
  });
});

describe('with a connection that breaks', () => {
  async function through<T>(
    work: (proxy: Awaited<ReturnType<typeof cuttingProxy>>, db: Db) => Promise<T>,
  ): Promise<T> {
    const direct = configFor(database.name, 'app_runtime');
    const proxy = await cuttingProxy(direct);
    const db = await createDb({ ...direct, ...LIMITS, port: proxy.port });
    try {
      return await work(proxy, db);
    } finally {
      await Promise.all(running.splice(0).map((worker) => worker.stop()));
      await db.close();
      await proxy.close();
    }
  }
  const now = () => database.admin.query(`UPDATE pgboss.job SET start_after = now()`);

  it.each([
    ['was done', 'after', 1],
    ['was not done', 'before', 2],
  ] as const)(
    'an unknown COMMIT that %s: the next delivery finds out, one effect',
    async (_, cut, expectedCalls) => {
      await through(async (proxy, db) => {
        const { eventId, nodeId } = await publish(acme);
        let calls = 0;
        const worker = await run(
          async (...args) => {
            calls += 1;
            await effectOnce(...args);
            if (calls === 1) proxy.arm(cut);
          },
          { db, queue: pools.queue },
        );
        await until('it is left for another delivery', inState(eventId, 'retry'));
        expect(proxy.cuts()).toBe(1);
        // Neither done nor "nothing was written": that is not known.
        expect(await jobs(eventId)).toMatchObject([
          { state: 'retry', output: { reason: 'outcome-unknown' } },
        ]);
        await now();
        await until('it is done', inState(eventId, 'completed'));
        expect([calls, await effects(nodeId), await markers(eventId)]).toEqual([
          expectedCalls,
          1,
          1,
        ]);
        expect(worker.entries).toMatchObject([
          { event: 'job-failed', reason: 'outcome-unknown', error: 'TenantTxOutcomeUnknownError' },
        ]);
      });
    },
  );

  it('no connection at all: tried again later, and done when there is one', async () => {
    await through(async (proxy, db) => {
      proxy.refuse(true);
      const { eventId, nodeId } = await publish(acme);
      const worker = await run(effectOnce, { db, queue: pools.queue });
      await until('it is left for later', inState(eventId, 'retry'));
      expect((await jobs(eventId))[0]?.wait).toBeGreaterThan(3);
      expect(worker.entries[0]).toMatchObject({ reason: 'database-unavailable' });
      proxy.refuse(false);
      await now();
      await until('it is done', inState(eventId, 'completed'));
      expect(await effects(nodeId)).toBe(1);
    });
  });
});

describe('starting', () => {
  const start = (consumers: readonly Consumer[], limits = LIMITS) =>
    startWorker({
      ...{ ...pools, consumers, limits },
      log: () => undefined,
      describeError: () => ({}),
    });
  const named = (name: string) => defineConsumer({ name, event: Noted, handle: effectOnce });

  it('refuses a consumer without a queue, or one that is there twice', async () => {
    await expect(start([named('sample.nowhere')])).rejects.toThrow('sample.nowhere: no queue');
    await expect(start([named(NAME), named(NAME)])).rejects.toThrow('is there twice');
  });

  it('refuses a queue that nothing would ever reach, or that loses what fails', async () => {
    await makeQueue(database, 'sample.elsewhere', { ...Noted, type: 'sample.node.other' });
    await expect(start([named('sample.elsewhere')])).rejects.toThrow('not subscribed to');
    await makeQueue(database, 'sample.careless');
    await database.owner.query(
      `UPDATE pgboss.queue SET dead_letter = NULL WHERE name = 'sample.careless'`,
    );
    await expect(start([named('sample.careless')])).rejects.toThrow('no dead letter queue');
    await database.owner.query(`DELETE FROM pgboss.subscription WHERE name = 'sample.careless'`);
  });

  it('refuses a lease that one attempt can outlast', async () => {
    const consumer = [named(NAME)];
    // The lease of the migration: 120 seconds. As long as an attempt is not long enough.
    const enough = { transactionTimeoutMs: 74_999, answerTimeoutMs: 5_000 };
    expect(attemptLimitMs(enough)).toBe(119_999);
    const worker = await start(consumer, enough);
    await worker.stop();
    const refused = start(consumer, { ...enough, transactionTimeoutMs: 75_000 });
    await expect(refused).rejects.toThrow('leased for 120000 ms, and one attempt can take 120000');
  });

  it('has room for the default limits of the gate', () => {
    const limitMs = attemptLimitMs({ transactionTimeoutMs: 60_000, answerTimeoutMs: 5_000 });
    // Pool 10, role check 20, BEGIN and opener 10, transaction 60, the answer to COMMIT 5.
    expect(limitMs).toBe(105_000);
  });

  it('refuses tables that are older than the library, and leaves nothing running', async () => {
    await database.admin.query('UPDATE pgboss.version SET version = version - 1');
    await expect(start([])).rejects.toThrow('missing or too old: migrate first');
    await database.admin.query('UPDATE pgboss.version SET version = version + 1');
  });
});

it('stops when the running handler is done, and takes nothing more', async () => {
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const [first, second] = [await publish(acme), await publish(acme)];
  const worker = await run(async (...args) => {
    entered.resolve(undefined);
    await release.promise;
    await effectOnce(...args);
  });
  await entered.promise;
  let stopped = false;
  const stopping = worker.stop().then(() => (stopped = true));
  await new Promise((done) => setTimeout(done, 300));
  expect(stopped).toBe(false);
  release.resolve(undefined);
  await stopping;
  const states = [...(await jobs(first.eventId)), ...(await jobs(second.eventId))];
  expect(states.map(({ state }) => state).sort()).toEqual(['completed', 'created']);
  expect((await effects(first.nodeId)) + (await effects(second.nodeId))).toBe(1);
  expect(worker.entries).toEqual([]);
});
