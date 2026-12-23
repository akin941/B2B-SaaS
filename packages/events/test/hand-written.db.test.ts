/**
 * Module code can write a job by hand, for its own tenant. One with settings of its own could stop
 * the queue for everybody: the database takes a job only with those of its queue.
 */
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { buildTwoTenantFixture } from '@aibos/testing';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineConsumer, publishEvent } from '../src/index.ts';
import {
  addEffect,
  contextOf,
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
const NAME = 'sample.shared';
let database: TestDatabase;
let pools: Pools;
const running: RunningWorker[] = [];

beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, NAME);
  await makeQueue(database, 'sample.elsewhere', { ...Noted, type: 'sample.node.other' });
  pools = await openPools(database.name);
});
afterAll(async () => {
  await pools.close();
  await database.drop();
});
beforeEach(async () => {
  await database.admin.query('DELETE FROM pgboss.job');
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((worker) => worker.stop()));
});

/** The settings app.create_event_consumer gives a queue, and so the ones a job must have. */
const OWN = {
  name: NAME as string,
  type: Noted.type,
  policy: 'standard',
  retry_limit: 8,
  retry_delay: 5,
  retry_backoff: true,
  retry_delay_max: 300 as number | null,
  expire_seconds: 120,
  deletion_seconds: 604_800,
  keep_until: sql`now() + 31536000 * interval '1 second'`,
  dead_letter: 'dead_letter' as string | null,
  heartbeat_seconds: null as number | null,
};
type Job = typeof OWN;

/** As module code of the first tenant, in the form `publishEvent` writes. */
async function write(change: Partial<Job> = {}, nodeId: string = newId()): Promise<string> {
  const job = { ...OWN, ...change };
  const ctx = contextOf(pools.db, acme, member);
  const id = newId();
  const data = {
    ...{ eventId: id, type: job.type, version: 1, tenantId: acme, actor: member },
    ...{ requestId: newId(), occurredAt: new Date().toISOString(), payload: { nodeId } },
  };
  await pools.db.withTenantTx(ctx, (tx) =>
    sql`INSERT INTO pgboss.job_common
          (id, name, data, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max,
           expire_seconds, deletion_seconds, keep_until, dead_letter, heartbeat_seconds)
        VALUES (${id}, ${job.name}, ${JSON.stringify(data)}::jsonb, ${job.policy},
          ${job.retry_limit}, ${job.retry_delay}, ${job.retry_backoff}, ${job.retry_delay_max},
          ${job.expire_seconds}, ${job.deletion_seconds}, ${job.keep_until}, ${job.dead_letter},
          ${job.heartbeat_seconds})`.execute(tx),
  );
  return id;
}
/** Whether the policy refused it; any other error is one of the test. */
async function refused(change: Partial<Job>, nodeId?: string): Promise<boolean> {
  try {
    await write(change, nodeId);
    return false;
  } catch (error) {
    expect(error).toMatchObject({
      code: '42501',
      message: expect.stringContaining('policy "publish_as_queue" for table') as string,
    });
    return true;
  }
}

async function publishForOther(): Promise<string> {
  const ctx = contextOf(pools.db, borea, boreaMember);
  return pools.db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId: newId() }));
}
const stateOf = async (id: string) =>
  (
    await database.admin.query<{ state: string }>(
      'SELECT state::text FROM pgboss.job WHERE id = $1 AND name = $2',
      [id, NAME],
    )
  ).rows[0]?.state;
const isDone = (id: string) => async () => (await stateOf(id)) === 'completed';

type Handle = (tx: TenantTx, ctx: TenantContext, payload: { nodeId: string }) => Promise<void>;
async function run(handle: Handle) {
  const consumer = defineConsumer({ name: NAME, event: Noted, handle });
  running.push(await runWorker(pools, [consumer]));
}

describe('one job of one tenant does not stop the queue of the others', () => {
  it('with a time that the sweep of lost jobs cannot add to', async () => {
    const poison = newId();
    await run(async (tx, ctx, { nodeId }) => {
      if (nodeId === poison) throw new Error('no');
      await addEffect(tx, ctx, nodeId);
    });
    const change = { keep_until: sql`'294276-12-31 23:59:59+00'::timestamptz`, expire_seconds: 1 };
    const wasRefused = await refused(change, poison);
    // Where it was taken: it is tried, cannot be put back, and its lease runs out.
    if (!wasRefused) await new Promise((done) => setTimeout(done, 3_000));
    // A job of the other tenant whose worker has died.
    const lost = await publishForOther();
    await database.admin.query(
      `UPDATE pgboss.job SET state = 'active', started_on = now() - interval '1 hour',
                             start_after = now() - interval '1 hour'
       WHERE id = $1`,
      [lost],
    );
    // The sweep takes it back, and after its pause it is handed over again.
    await until('the other tenant is served', isDone(lost), 25_000);
    expect(wasRefused).toBe(true);
  });

  it('with a policy that allows one active job', async () => {
    const slow = newId();
    let released = false;
    const handle: Handle = async (tx, ctx, { nodeId }) => {
      while (nodeId === slow && !released) await sql`SELECT pg_sleep(0.1)`.execute(tx);
      await addEffect(tx, ctx, nodeId);
    };
    await run(handle);
    await run(handle);
    const taken = [
      await refused({ policy: 'singleton' }, slow),
      await refused({ policy: 'singleton' }, slow),
    ];
    if (!taken[0]) await new Promise((done) => setTimeout(done, 1_500));
    const other = await publishForOther();
    try {
      await until('the other tenant is served', isDone(other), 8_000);
    } finally {
      released = true;
    }
    expect(taken).toEqual([true, true]);
  });

  it('with retries without end and without a pause', async () => {
    const poison = newId();
    await run(async (tx, ctx, { nodeId }) => {
      if (nodeId === poison) throw new Error('no');
      await addEffect(tx, ctx, nodeId);
    });
    const change = { retry_limit: 2_147_483_647, retry_delay: 0, retry_backoff: false };
    const wasRefused = await refused(change, poison);
    const other = await publishForOther();
    await until('the other tenant is served', isDone(other), 10_000);
    expect(wasRefused).toBe(true);
  });
});

describe('a job by hand is taken with the settings of its queue alone', () => {
  it('as it is', async () => {
    const id = await write();
    expect(await stateOf(id)).toBe('created');
  });

  it.each<[string, Partial<Job>]>([
    ['another policy', { policy: 'short' }],
    ['a retry more', { retry_limit: 9 }],
    ['a retry less', { retry_limit: 7 }],
    ['a shorter pause', { retry_delay: 4 }],
    ['pauses that do not grow', { retry_backoff: false }],
    ['a longer longest pause', { retry_delay_max: 301 }],
    ['no longest pause', { retry_delay_max: null }],
    ['a shorter lease', { expire_seconds: 119 }],
    ['a longer lease', { expire_seconds: 1_209_600 }],
    ['a job that is never deleted', { deletion_seconds: 0 }],
    ['a second longer to live', { keep_until: sql`now() + 31536001 * interval '1 second'` }],
    ['no time to live', { keep_until: sql`now()` }],
    ['an endless time to live', { keep_until: sql`'infinity'::timestamptz` }],
    ['no dead letter queue', { dead_letter: null }],
    ['itself as dead letter queue', { dead_letter: NAME }],
    ['another dead letter queue', { dead_letter: 'sample.elsewhere' }],
    ['a heartbeat nobody sends', { heartbeat_seconds: 10 }],
    ['a queue that has not subscribed to the event', { name: 'sample.elsewhere' }],
    ['an event its queue has not subscribed to', { type: 'sample.node.other' }],
    ['the dead letter queue as its queue', { name: 'dead_letter', dead_letter: null }],
    ['a queue that is not there', { name: 'sample.nowhere' }],
  ])('not with %s', async (_, change) => {
    expect(await refused(change)).toBe(true);
    const { rows } = await database.admin.query('SELECT FROM pgboss.job');
    expect(rows).toHaveLength(0);
  });

  it('and with no value where the queue has none', async () => {
    // NULL is equal to NULL, and to nothing else.
    await database.owner.query(
      `UPDATE pgboss.queue SET retry_delay_max = NULL WHERE name = '${NAME}'`,
    );
    try {
      expect(await refused({})).toBe(true);
      expect(await refused({ retry_delay_max: null })).toBe(false);
    } finally {
      await database.owner.query(
        `UPDATE pgboss.queue SET retry_delay_max = 300 WHERE name = '${NAME}'`,
      );
    }
  });
});
