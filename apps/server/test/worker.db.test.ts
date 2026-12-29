/** The worker as the server composes it: its configuration, its log and its description of errors. */
import { Secret } from '@aibos/config';
import { defineEvent, newId, type Actor } from '@aibos/contracts';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineConsumer, publishEvent } from '@aibos/events';
import { recordAudit } from '@aibos/audit';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runWorker } from '../src/worker.ts';

const Noted = defineEvent({
  type: 'sample.node.noted',
  version: 1,
  payload: z.strictObject({ nodeId: z.uuid() }),
});
const NAME = 'sample.composed';
const [tenantId, userId, membershipId] = [newId(), newId(), newId()];
let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: ['platform', 'audit', 'organization', 'identity', 'events'].map((name) =>
      resolve(repositoryRoot, 'packages', name, 'migrations'),
    ),
  });
  superuser = await scratch.connect('superuser');
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ('${tenantId}', 'composed', 'Composed', 'tr', 'TRY');
     INSERT INTO app.app_user (id, email, display_name)
     VALUES ('${userId}', 'member@example.test', 'Member');
     INSERT INTO app.membership (tenant_id, id, user_id, type, status)
     VALUES ('${tenantId}', '${membershipId}', '${userId}', 'internal', 'active');
     SELECT app.create_event_consumer('${NAME}', '${Noted.type}')`,
  );
});
afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const secrets = resolve(repositoryRoot, 'infra/compose/.secrets');
const { host = '', port = 0, user = '', password } = localConnection({ role: 'app_runtime' });
const env = (change: Record<string, string> = {}) => ({
  ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name, DB_USER: user },
  DB_PASSWORD_FILE: resolve(secrets, 'app_runtime_password'),
  DB_QUEUE_PASSWORD_FILE: resolve(secrets, 'app_queue_password'),
  ...change,
});

/** As a request does, in a pool of its own. */
async function publish(actor: Actor, nodeId: string = newId()) {
  const secret = new Secret(password as string);
  const db = await createDb({ host, port, user, database: scratch.name, password: secret });
  try {
    const ctx = issueTenantContext(db, { tenantId, actor, requestId: newId() });
    const eventId = await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId }));
    return { eventId, requestId: ctx.requestId };
  } finally {
    await db.close();
  }
}

it('runs a consumer, and logs a failure of it with its kind and place and not its message', async () => {
  const written: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    written.push(String(text));
    return true;
  });
  const done: string[] = [];
  let attempts = 0;
  const consumer = defineConsumer({
    name: NAME,
    event: Noted,
    handle: (_tx, ctx, { nodeId }) => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError(`a private word of ${nodeId}`));
      done.push(ctx.tenantId);
      return Promise.resolve();
    },
  });
  const worker = await runWorker(env(), [consumer]);
  try {
    const { eventId, requestId } = await publish({ type: 'system', name: 'tenant-provisioning' });

    await vi.waitFor(() => {
      expect(written).toHaveLength(1);
    }, 20_000);
    const { time, at, ...entry } = JSON.parse(written[0] ?? '') as Record<string, unknown>;
    expect(entry).toEqual({
      ...{ event: 'job-failed', level: 'warn', queue: NAME, jobId: eventId, count: 1 },
      ...{ eventId, tenantId, requestId },
      ...{ reason: 'handler-failed', error: 'TypeError' },
    });
    expect(Date.parse(String(time))).not.toBeNaN();
    expect(JSON.stringify(at)).toContain('worker.db.test.ts');
    expect(written[0]).not.toContain('private');

    await superuser.query('UPDATE pgboss.job SET start_after = now()');
    await vi.waitFor(() => {
      expect(done).toEqual([tenantId]);
    }, 20_000);
    expect(worker.consumers).toBe(1);
  } finally {
    await worker.close();
  }
  const { rows } = await superuser.query('SELECT state::text FROM pgboss.job');
  expect(rows).toEqual([{ state: 'completed' }]);
  expect(written).toHaveLength(1);
});

it('records the actor of the job in the audit, once however often the event is delivered', async () => {
  const nodeId = newId();
  let calls = 0;
  const consumer = defineConsumer({
    ...{ name: NAME, event: Noted },
    handle: async (tx, ctx, payload) => {
      calls += 1;
      await recordAudit(tx, ctx, {
        ...{ actionKey: 'sample.node.note', actionVersion: 1, outcome: 'succeeded' },
        ...{ resourceType: 'node', resourceId: payload.nodeId },
      });
      // What the first attempt has recorded goes with it.
      if (calls === 1) throw new Error('after the audit');
    },
  });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const worker = await runWorker(env(), [consumer]);
  try {
    const actor: Actor = { type: 'human', userId, membershipId } as Actor;
    const { eventId, requestId } = await publish(actor, nodeId);
    const state = async () =>
      (
        await superuser.query<{ state: string }>(
          'SELECT state::text FROM pgboss.job WHERE id = $1',
          [eventId],
        )
      ).rows;
    const reaches = (wanted: string) =>
      vi.waitFor(async () => {
        expect(await state()).toEqual([{ state: wanted }]);
      }, 20_000);
    const recorded = async () =>
      (
        await superuser.query<Record<string, unknown>>(
          `SELECT tenant_id, actor_type, actor_id, request_id, outcome
           FROM app.audit_event WHERE resource_id = $1`,
          [nodeId],
        )
      ).rows;

    await reaches('retry');
    expect(await recorded()).toEqual([]);
    await superuser.query('UPDATE pgboss.job SET start_after = now() WHERE id = $1', [eventId]);
    await reaches('completed');
    const once = [
      {
        ...{ tenant_id: tenantId, actor_type: 'human', actor_id: membershipId },
        ...{ request_id: requestId, outcome: 'succeeded' },
      },
    ];
    expect(await recorded()).toEqual(once);

    // As after an answer that got lost: done, and handed over once more.
    const again = `UPDATE pgboss.job SET state = 'retry', start_after = now(), completed_on = NULL
                   WHERE id = $1`;
    await superuser.query(again, [eventId]);
    await reaches('completed');
    expect(await recorded()).toEqual(once);
    expect(calls).toBe(2);
  } finally {
    await worker.close();
  }
});

it('names the SQLSTATE and the queue of a queue that cannot be read, and nothing else', async () => {
  const written: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    written.push(String(text));
    return true;
  });
  // By hand, as the owner: more than a gigabyte as text, which the server cannot write out. The one
  // fetch of the queue reads it, and fails for as long as it is there.
  const owner = await scratch.connect('app_owner');
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO pgboss.job (name, data, dead_letter)
     SELECT name, (SELECT jsonb_agg('1e131071'::numeric) FROM generate_series(1, 9000)), dead_letter
     FROM pgboss.queue WHERE name = $1 RETURNING id`,
    [NAME],
  );
  const consumer = defineConsumer({
    ...{ name: NAME, event: Noted },
    handle: () => Promise.resolve(),
  });
  const worker = await runWorker(env(), [consumer]);
  try {
    await vi.waitFor(() => {
      expect(written.join('')).toContain('queue-error');
    }, 60_000);
  } finally {
    await superuser.query('DELETE FROM pgboss.job WHERE id = $1', [rows[0]?.id]);
    await worker.close();
    await owner.end();
  }
  const line = written.find((text) => text.includes('queue-error')) ?? '';
  const { time, ...entry } = JSON.parse(line) as Record<string, unknown>;
  expect(entry).toEqual({
    ...{ event: 'queue-error', level: 'error', error: 'object' },
    ...{ sqlstate: '54000', queue: NAME },
  });
  expect(Date.parse(String(time))).not.toBeNaN();
});

it('does not start a consumer whose lease one transaction can outlast', async () => {
  const consumer = defineConsumer({
    ...{ name: NAME, event: Noted },
    handle: () => Promise.resolve(),
  });
  const long = env({ DB_TRANSACTION_TIMEOUT_MS: '75000' });
  await expect(runWorker(long, [consumer])).rejects.toThrow(
    `Consumer ${NAME}: a job is leased for 120000 ms, and one attempt can take 125000 ms`,
  );
  // Without a consumer there is no lease to outlast.
  const worker = await runWorker(long, []);
  await worker.close();
});
