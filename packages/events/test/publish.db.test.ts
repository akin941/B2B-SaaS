/** Publishing: together with the change or not at all, and never for anybody else. */
import { defineEvent, newId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb } from '@aibos/db/bootstrap';
import { buildTwoTenantFixture } from '@aibos/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventPublishError, publishEvent } from '../src/index.ts';
import {
  addNode,
  configFor,
  contextOf,
  makeQueue,
  Noted,
  openDatabase,
  people,
  type TestDatabase,
} from './support/world.ts';

const { acme, borea, member } = people(buildTwoTenantFixture());
let database: TestDatabase;
let db: Db;

beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, 'sample.first');
  await makeQueue(database, 'sample.second');
  // Through PgBouncer in transaction mode, as the API: publishing has to work there.
  const config = configFor(database.name, 'app_runtime', 'pooler');
  expect(config.port).not.toBe(configFor(database.name, 'app_runtime').port);
  db = await createDb(config);
});
afterAll(async () => {
  await db.close();
  await database.drop();
});
beforeEach(async () => {
  await database.admin.query('DELETE FROM pgboss.job');
});

const inAcme = <T>(work: (tx: TenantTx, ctx: TenantContext) => Promise<T>): Promise<T> => {
  const ctx = contextOf(db, acme, member);
  return db.withTenantTx(ctx, (tx) => work(tx, ctx));
};
interface JobRow {
  id: string;
  name: string;
  data: Record<string, unknown>;
}
const jobs = async () =>
  (await database.admin.query<JobRow>('SELECT id, name, data FROM pgboss.job ORDER BY name')).rows;
const nodeExists = async (name: string) =>
  (await database.admin.query('SELECT FROM app.org_node WHERE name = $1', [name])).rows.length > 0;

describe('publishEvent', () => {
  it('commits the change and one job per consumer together, through the pooler', async () => {
    const name = `node ${newId()}`;
    const before = Date.now();
    const { nodeId, eventId, requestId } = await inAcme(async (tx, ctx) => {
      const nodeId = await addNode(tx, acme, name);
      const eventId = await publishEvent(tx, ctx, Noted, { nodeId, count: 3 });
      return { nodeId, eventId, requestId: ctx.requestId };
    });
    expect(await nodeExists(name)).toBe(true);
    const found = await jobs();
    expect(found.map(({ id, name }) => [id, name])).toEqual([
      [eventId, 'sample.first'],
      [eventId, 'sample.second'],
    ]);
    for (const { data } of found) {
      const { occurredAt, ...rest } = data;
      expect(rest).toEqual({
        ...{ eventId, type: 'sample.node.noted', version: 1, tenantId: acme },
        ...{ actor: member, requestId, payload: { nodeId, count: 3 } },
      });
      expect(Date.parse(String(occurredAt))).toBeGreaterThanOrEqual(before);
      expect(Date.parse(String(occurredAt))).toBeLessThanOrEqual(Date.now());
    }
  });

  it('leaves neither after a rollback, nor after an error behind it', async () => {
    const name = `node ${newId()}`;
    const failure = new Error('after publishing');
    const work = inAcme(async (tx, ctx) => {
      const nodeId = await addNode(tx, acme, name);
      await publishEvent(tx, ctx, Noted, { nodeId });
      throw failure;
    });
    await expect(work).rejects.toBe(failure);
    const failing = inAcme(async (tx, ctx) => {
      const nodeId = await addNode(tx, acme, name);
      await publishEvent(tx, ctx, Noted, { nodeId });
      await addNode(tx, borea, 'not mine');
    });
    await expect(failing).rejects.toMatchObject({ code: '42501' });
    expect(await nodeExists(name)).toBe(false);
    expect(await jobs()).toEqual([]);
  });

  it('writes nothing for an event nobody has subscribed to', async () => {
    const Other = defineEvent({ ...Noted, type: 'sample.node.ignored' });
    await inAcme((tx, ctx) => publishEvent(tx, ctx, Other, { nodeId: newId() }));
    expect(await jobs()).toEqual([]);
  });

  it.each<[string, (tx: TenantTx, ctx: TenantContext) => Promise<unknown>, string]>([
    [
      'an event that was not defined',
      (tx, ctx) => publishEvent(tx, ctx, { ...Noted }, { nodeId: newId() }),
      'Not an event of defineEvent',
    ],
    [
      'a field that is not in the payload',
      (tx, ctx) => publishEvent(tx, ctx, Noted, { nodeId: newId(), note: 'x' } as never),
      'Wrong payload: payload',
    ],
    [
      'a value of another form, without repeating it',
      (tx, ctx) => publishEvent(tx, ctx, Noted, { nodeId: 'a secret word' }),
      'Wrong payload: nodeId',
    ],
  ])('refuses %s, and the change goes with it', async (_, publish, message) => {
    const name = `node ${newId()}`;
    const work = inAcme(async (tx, ctx) => {
      await addNode(tx, acme, name);
      await publish(tx, ctx);
    });
    await expect(work).rejects.toThrow(new EventPublishError(message));
    expect(await nodeExists(name)).toBe(false);
  });

  it.each([
    ['an agent', { type: 'agent', serviceIdentityId: newId() } as const, 'agent-actor'],
    ['a system name of no list', { type: 'system', name: 'made-up' } as const, 'unknown-system'],
  ])('refuses the actor %s: no worker would accept it', async (_, actor, reason) => {
    const ctx = contextOf(db, acme, actor);
    const work = db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId: newId() }));
    await expect(work).rejects.toThrow(reason);
    expect(await jobs()).toEqual([]);
  });

  it('takes a system actor that is on the list', async () => {
    const ctx = contextOf(db, acme, { type: 'system', name: 'tenant-provisioning' });
    await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId: newId() }));
    expect(await jobs()).toHaveLength(2);
  });
});

/** By `publish_own`: the other policy has a name of its own in the message. */
const REFUSED = { code: '42501', message: /row-level security policy for table "job_common"/ };

describe('the database takes a job for the tenant and actor of the transaction alone', () => {
  it('not with the context of another tenant', async () => {
    const other = contextOf(db, borea, member);
    const work = inAcme((tx) => publishEvent(tx, other, Noted, { nodeId: newId() }));
    await expect(work).rejects.toMatchObject({ code: '42501' });
  });

  /** With the settings of its queue, so that only what the job says of itself can be wrong. */
  const insert = (tx: TenantTx, data: object) =>
    sql`INSERT INTO pgboss.job_common
          (id, name, data, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max,
           expire_seconds, deletion_seconds, keep_until, dead_letter, heartbeat_seconds)
        SELECT ${newId()}::uuid, name, ${JSON.stringify(data)}::jsonb, policy, retry_limit,
               retry_delay, retry_backoff, retry_delay_max, expire_seconds, deletion_seconds,
               now() + retention_seconds * interval '1 second', dead_letter, heartbeat_seconds
        FROM pgboss.queue WHERE name = 'sample.first'`.execute(tx);

  // What module code could write by hand, with a valid form throughout.
  it.each<[string, (own: object) => object]>([
    ['another tenant', (own) => ({ ...own, tenantId: borea })],
    ['no tenant', (own) => ({ ...own, tenantId: undefined })],
    ['no actor', (own) => ({ ...own, actor: undefined })],
    [
      'the membership of somebody else',
      (own) => ({ ...own, actor: { ...member, membershipId: newId() } }),
    ],
    [
      'a system actor',
      (own) => ({ ...own, actor: { type: 'system', name: 'tenant-provisioning' } }),
    ],
    ['an agent', (own) => ({ ...own, actor: { type: 'agent', serviceIdentityId: newId() } })],
    ['an actor of no kind', (own) => ({ ...own, actor: { ...member, type: 'other' } })],
    ['a text', () => 'text' as never],
    ['a list', (own) => [own]],
  ])('not one that names %s', async (_, forge) => {
    const own = { type: Noted.type, tenantId: acme, actor: member };
    await expect(inAcme((tx) => insert(tx, forge(own)))).rejects.toMatchObject({
      code: REFUSED.code,
      message: expect.stringMatching(REFUSED.message) as string,
    });
    // The same statement with the truth is taken: it was not something else that refused.
    await expect(inAcme((tx) => insert(tx, own))).resolves.toBeDefined();
  });

  it.each([
    ['read a job', sql`SELECT id FROM pgboss.job_common`],
    ['read a job through the parent table', sql`SELECT id FROM pgboss.job`],
    ['count the jobs', sql`SELECT count(*) FROM pgboss.job_common`],
    ['change a job', sql`UPDATE pgboss.job_common SET data = '{}'`],
    ['delete a job', sql`DELETE FROM pgboss.job_common`],
    [
      'say that a job is done',
      sql`INSERT INTO pgboss.job_common (name, state) VALUES ('x', 'completed')`,
    ],
    ['get a job back', sql`INSERT INTO pgboss.job_common (name) VALUES ('x') RETURNING data`],
    ['subscribe a queue', sql`INSERT INTO pgboss.subscription (event, name) VALUES ('a', 'b')`],
    ['change a queue', sql`UPDATE pgboss.queue SET retry_limit = 0`],
    ['see how full a queue is', sql`SELECT queued_count FROM pgboss.queue`],
    ['make a queue', sql`SELECT pgboss.create_queue('x', '{}')`],
    ['make a consumer', sql`SELECT app.create_event_consumer('x.y', 'a.b.c')`],
  ])('app_runtime cannot %s', async (_, statement) => {
    await expect(inAcme((tx) => statement.execute(tx))).rejects.toMatchObject({
      code: '42501',
      message: expect.stringMatching(/^permission denied/) as string,
    });
  });
});

it('takes a payload of a schema with a brand', () => {
  const Branded = z.uuid().brand('NodeId');
  expect(() =>
    defineEvent({ type: 'a.b.c', version: 1, payload: z.strictObject({ id: Branded }) }),
  ).not.toThrow();
});
