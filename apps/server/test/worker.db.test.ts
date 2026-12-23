/** The worker as the server composes it: its configuration, its log and its description of errors. */
import { Secret } from '@aibos/config';
import { defineEvent, newId } from '@aibos/contracts';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineConsumer, publishEvent } from '@aibos/events';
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
const tenantId = newId();
let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: ['platform', 'organization', 'identity', 'events'].map((name) =>
      resolve(repositoryRoot, 'packages', name, 'migrations'),
    ),
  });
  superuser = await scratch.connect('superuser');
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ('${tenantId}', 'composed', 'Composed', 'tr', 'TRY');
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
    const secret = new Secret(password as string);
    const db = await createDb({ host, port, user, database: scratch.name, password: secret });
    const ctx = issueTenantContext(db, {
      tenantId,
      actor: { type: 'system', name: 'tenant-provisioning' },
      requestId: newId(),
    });
    const eventId = await db.withTenantTx(ctx, (tx) =>
      publishEvent(tx, ctx, Noted, { nodeId: newId() }),
    );
    await db.close();

    await vi.waitFor(() => {
      expect(written).toHaveLength(1);
    }, 20_000);
    const { time, at, ...entry } = JSON.parse(written[0] ?? '') as Record<string, unknown>;
    expect(entry).toEqual({
      ...{ event: 'job-failed', consumer: NAME, jobId: eventId, attempt: 1 },
      ...{ eventId, tenantId, requestId: ctx.requestId },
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
