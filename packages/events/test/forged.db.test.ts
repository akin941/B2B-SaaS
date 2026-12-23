/**
 * Jobs written straight into the table of the queue, by somebody who may: a worker acts on none
 * whose claim the database does not confirm, and says nothing of what was in it.
 */
import { defineEvent, newId } from '@aibos/contracts';
import { buildTwoTenantFixture, canaryOf } from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineConsumer, type Consumer } from '../src/index.ts';
import {
  addEffect,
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

const { acme, borea, member, boreaMember, formerMember } = people(buildTwoTenantFixture());
const CANARY = canaryOf('borea_demo');
let database: TestDatabase;
let pools: Pools;
let worker: RunningWorker;
let calls: { tenantId: string; nodeId: string }[] = [];
let suspended: string;
let inSuspended: typeof member;
let disabled: typeof member;
let external: typeof member;

const consumer: Consumer = defineConsumer({
  name: 'sample.guarded',
  event: Noted,
  handle: async (tx, ctx, { nodeId }) => {
    calls.push({ tenantId: ctx.tenantId, nodeId });
    await addEffect(tx, ctx, nodeId);
  },
});

beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, consumer.name);
  const { admin } = database;
  // A tenant that is suspended, with an active member; and a disabled person of the first tenant.
  suspended = newId();
  await admin.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency, status)
     VALUES ($1, 'suspended', 'Suspended', 'tr', 'TRY', 'suspended')`,
    [suspended],
  );
  const person = async (tenantId: string, status: string, type = 'internal') => {
    const [userId, membershipId] = [newId(), newId()];
    await admin.query(
      `INSERT INTO app.app_user (id, email, display_name, status) VALUES ($1, $2, 'Someone', $3)`,
      [userId, `${userId}@example.test`, status],
    );
    const node = newId();
    await admin.query(
      `INSERT INTO app.org_node (tenant_id, id, type, name) VALUES ($1, $2, 'legal_entity', $3)`,
      [tenantId, node, `home ${node}`],
    );
    await admin.query(
      `INSERT INTO app.membership (tenant_id, id, user_id, type, home_node_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, membershipId, userId, type, node],
    );
    return { type: 'human', userId, membershipId } as const;
  };
  inSuspended = await person(suspended, 'active');
  disabled = await person(acme, 'disabled');
  external = await person(acme, 'active', 'external');
  pools = await openPools(database.name);
  worker = await runWorker(pools, [consumer]);
});
afterAll(async () => {
  await worker.stop();
  await pools.close();
  await database.drop();
});
beforeEach(async () => {
  calls = [];
  await database.admin.query('DELETE FROM pgboss.job');
});

const envelope = (change: Record<string, unknown> = {}) => ({
  ...{ eventId: newId(), type: Noted.type, version: Noted.version, tenantId: acme, actor: member },
  ...{ requestId: newId(), occurredAt: new Date().toISOString(), payload: { nodeId: newId() } },
  ...change,
});

/** The settings are those of the queue, as `publishEvent` copies them. */
async function insertJob(data: unknown): Promise<string> {
  const { rows } = await database.admin.query<{ id: string }>(
    `INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, retry_backoff, dead_letter)
     SELECT name, $2::jsonb, retry_limit, retry_delay, retry_backoff, dead_letter
     FROM pgboss.queue WHERE name = $1 RETURNING id`,
    [consumer.name, JSON.stringify(data)],
  );
  return rows[0]?.id ?? '';
}
const jobRow = async (id: string) =>
  (
    await database.admin.query<{ state: string; retry_count: number; output: unknown }>(
      'SELECT state::text, retry_count, output FROM pgboss.job WHERE id = $1',
      [id],
    )
  ).rows[0];
const settled = async (id: string) =>
  ['completed', 'failed'].includes((await jobRow(id))?.state ?? '');

const effects = async () =>
  (await database.admin.query(`SELECT FROM app.org_node WHERE name LIKE 'effect %'`)).rows.length;

it('a job that tells the truth is done', async () => {
  const before = await effects();
  const nodeId = newId();
  const id = await insertJob(envelope({ payload: { nodeId } }));
  await until('the job is settled', () => settled(id));
  expect(await jobRow(id)).toMatchObject({ state: 'completed', retry_count: 0 });
  expect(calls).toEqual([{ tenantId: acme, nodeId }]);
  expect(await effects()).toBe(before + 1);
});

const Later = defineEvent({ ...Noted, version: 2 });
/** What is wrong, how, and what the log calls it. */
const FORGED: [string, () => unknown, string][] = [
  ['no tenant', () => envelope({ tenantId: undefined }), 'no-tenant'],
  ['a tenant of null', () => envelope({ tenantId: null }), 'no-tenant'],
  ['no actor', () => envelope({ actor: undefined }), 'no-actor'],
  ['an unknown tenant', () => envelope({ tenantId: newId() }), 'unknown-tenant'],
  [
    'an unknown tenant and a system actor',
    () => envelope({ tenantId: newId(), actor: { type: 'system', name: 'tenant-provisioning' } }),
    'unknown-tenant',
  ],
  ['a tenant that is no id', () => envelope({ tenantId: CANARY }), 'invalid-envelope'],
  [
    'the other tenant with a member of this one',
    () => envelope({ tenantId: borea }),
    'no-membership',
  ],
  [
    'this tenant with a member of the other',
    () => envelope({ actor: boreaMember }),
    'no-membership',
  ],
  [
    'the membership of one and the person of another',
    () => envelope({ actor: { ...member, userId: formerMember.userId } }),
    'no-membership',
  ],
  [
    'a membership nobody has',
    () => envelope({ actor: { ...member, membershipId: newId() } }),
    'no-membership',
  ],
  ['an inactive membership', () => envelope({ actor: formerMember }), 'membership-inactive'],
  ['an external member', () => envelope({ actor: external }), 'membership-external'],
  ['a disabled person', () => envelope({ actor: disabled }), 'person-disabled'],
  [
    'a suspended tenant',
    () => envelope({ tenantId: suspended, actor: inSuspended }),
    'tenant-suspended',
  ],
  [
    'an invented system name',
    () => envelope({ actor: { type: 'system', name: 'made-up' } }),
    'unknown-system-actor',
  ],
  [
    'an agent',
    () => envelope({ actor: { type: 'agent', serviceIdentityId: newId() } }),
    'agent-actor',
  ],
  [
    'an agent on behalf of a real member',
    () => {
      const { userId, membershipId } = member;
      const onBehalfOf = { userId, membershipId };
      return envelope({ actor: { type: 'agent', serviceIdentityId: newId(), onBehalfOf } });
    },
    'agent-actor',
  ],
  [
    'an actor of no kind',
    () => envelope({ actor: { ...member, type: 'root' } }),
    'invalid-envelope',
  ],
  ['a field more', () => envelope({ [CANARY]: CANARY }), 'invalid-envelope'],
  [
    'a field more in the actor',
    () => envelope({ actor: { ...member, role: CANARY } }),
    'invalid-envelope',
  ],
  ['another version', () => envelope({ version: Later.version }), 'unknown-version'],
  ['a version as text', () => envelope({ version: '1' }), 'invalid-envelope'],
  ['another event', () => envelope({ type: 'sample.node.other' }), 'unknown-event'],
  ['a text in the payload', () => envelope({ payload: { nodeId: CANARY } }), 'invalid-payload'],
  [
    'a field more in the payload',
    () => envelope({ payload: { nodeId: newId(), note: CANARY } }),
    'invalid-payload',
  ],
  ['no payload', () => envelope({ payload: undefined }), 'invalid-envelope'],
  ['an event id that is no id', () => envelope({ eventId: CANARY }), 'invalid-envelope'],
  ['no content', () => null, 'no-tenant'],
  ['a text as content', () => CANARY, 'no-tenant'],
  ['a list as content', () => [envelope()], 'no-tenant'],
];

describe('a forged job', () => {
  it.each(FORGED)('with %s is dead-lettered at once', async (_, forge, reason) => {
    const before = await effects();
    const logged = worker.entries.length;
    const id = await insertJob(forge());
    await until('the job is settled', () => settled(id));

    // Failed for good at the first attempt, with a reason and nothing else kept.
    expect(await jobRow(id)).toEqual({ state: 'failed', retry_count: 0, output: { reason } });
    const { rows } = await database.admin.query(
      `SELECT source_name, source_id, source_retry_count, source_output FROM pgboss.job
       WHERE name = 'dead_letter'`,
    );
    expect(rows).toEqual([
      ...[
        {
          source_name: consumer.name,
          source_id: id,
          source_retry_count: 0,
          source_output: { reason },
        },
      ],
    ]);
    // The handler was never called, and nothing was written: no effect, no marker.
    expect(calls).toEqual([]);
    expect(await effects()).toBe(before);
    const entries = worker.entries.slice(logged);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ event: 'job-rejected', consumer: consumer.name, reason });
    expect(entries[0]?.['jobId']).toBe(id);
  });

  it('leaves a word of what it contained in no entry of the log', () => {
    const log = JSON.stringify(worker.entries);
    expect(worker.entries.length).toBeGreaterThanOrEqual(FORGED.length);
    for (const word of [CANARY, 'canary', 'borea demo', 'made-up', 'sample.node.other']) {
      expect(log).not.toContain(word);
    }
    const known = [
      'event',
      'consumer',
      'jobId',
      'attempt',
      'eventId',
      'tenantId',
      'requestId',
      'reason',
    ];
    expect([...new Set(worker.entries.flatMap(Object.keys))].sort()).toEqual(known.sort());
  });

  it('that never was marked does not stand in the way of a true one with its event id', async () => {
    const eventId = newId();
    const forged = await insertJob(envelope({ eventId, actor: formerMember }));
    await until('the forged one is settled', () => settled(forged));
    const id = await insertJob(envelope({ eventId }));
    await until('the true one is settled', () => settled(id));
    expect(calls).toHaveLength(1);
  });
});
