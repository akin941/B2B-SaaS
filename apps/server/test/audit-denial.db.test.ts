/** A refusal of the guard leaves an event in the tenant's audit, and changes nothing of the answer. */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import { createDb, issueTenantContext, type DbConfig } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineRoute } from '@aibos/registry';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { GuardPorts } from '../src/http/guard.ts';
import { buildServer } from '../src/http/server.ts';
import type { LogEntry } from '../src/logging.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
const tenantId = newId();
const userId = newId();
const membershipId = newId();

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  superuser = await scratch.connect('superuser');
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ($1, 'denial', 'T', 'en', 'EUR')`,
    [tenantId],
  );
});

afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

const PORT_LIMIT = 1_500;

async function serving(change: Partial<GuardPorts> = {}, limits: Partial<DbConfig> = {}) {
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  const db = await createDb({
    ...{ host, port, user, database: scratch.name, password: secret },
    ...limits,
  });
  const logs: LogEntry[] = [];
  let handled = 0;
  const contextOf = (requestId: string) =>
    issueTenantContext(db, {
      tenantId,
      actor: { type: 'human', userId, membershipId },
      requestId,
    });
  const app = buildServer({
    routes: [
      defineRoute({
        id: 'test.thing.read',
        method: 'GET',
        path: '/api/v1/things',
        access: { kind: 'tenant', permission: 'test.thing.read' },
        response: z.strictObject({ done: z.boolean() }),
        handler: () => {
          handled += 1;
          return { done: true };
        },
      }),
    ],
    ports: {
      sessions: {
        resolve: () =>
          Promise.resolve({ userId: userId as never, sessionId: 's', expiresAt: new Date() }),
      },
      tenants: { resolve: ({ requestId }) => Promise.resolve(contextOf(requestId)) },
      policy: {
        assertServes: () => undefined,
        authorize: () => Promise.resolve({ allowed: false, reason: 'test' }),
      },
      limited: () => Promise.reject(new Error('no limit is reached here')),
      ...change,
      db,
      log: (entry) => logs.push(entry),
    },
    config: {
      ...{ bodyLimitBytes: 1_000, maxJsonDepth: 4, headersTimeoutMs: 5_000 },
      ...{ requestTimeoutMs: 5_000, portTimeoutMs: PORT_LIMIT, trustedProxies: [] },
      ...{ allowedOrigins: ['https://app.example.test'] },
      ...{ requestsPerMinute: 1_000, denialsPerMinute: 1_000 },
      ...{ transactionTimeoutMs: 60_000, handlerMarginMs: 15_000 },
    },
  });
  /** The status, the body without its request id, the headers without the clock, and the id. */
  const ask = async () => {
    const reply = await app.inject({ url: '/api/v1/things' });
    const { error } = reply.json<{ error: { code: string; requestId: string } }>();
    const { date, ...headers } = reply.headers;
    return {
      answer: { status: reply.statusCode, code: error.code, headers },
      requestId: error.requestId,
      date,
    };
  };
  const close = async () => {
    await app.close();
    await db.close();
  };
  return { db, ask, logs, close, contextOf, handled: () => handled };
}

const events = async (requestId: string) =>
  (
    await superuser.query<Record<string, unknown>>(
      `SELECT tenant_id, actor_type, actor_id, action_key, action_version, resource_type, outcome,
              reason FROM app.audit_event WHERE request_id = $1`,
      [requestId],
    )
  ).rows;

const DENIED = {
  // The audit names the member, the log line of the same request the user.
  ...{ tenant_id: tenantId, actor_type: 'human', actor_id: membershipId },
  ...{ action_key: 'test.thing.read', action_version: 1, resource_type: 'route' },
  ...{ outcome: 'denied', reason: 'test.thing.read' },
};
const ofEvent = (logs: LogEntry[], event: string) => logs.filter((entry) => entry.event === event);

describe('a denial of somebody with a tenant context', () => {
  it.each<[string, Partial<GuardPorts>]>([
    ['the policy refuses', {}],
    [
      'the policy fails',
      { policy: { assertServes: () => undefined, authorize: () => Promise.reject(new Error()) } },
    ],
  ])('is in the audit when %s', async (_, change) => {
    const server = await serving(change);
    const { answer, requestId } = await server.ask();
    expect(answer).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    // At once: the event is written before the answer.
    expect(await events(requestId)).toEqual([DENIED]);
    expect(ofEvent(server.logs, 'request')).toMatchObject([
      { requestId, route: 'test.thing.read', status: 403, tenantId, actorId: userId },
    ]);
    expect(server.handled()).toBe(0);
    await server.close();
  });

  it('answers the same where the event cannot be written, and says so in the log', async () => {
    const server = await serving();
    const written = await server.ask();
    await superuser.query('REVOKE INSERT ON app.audit_event FROM app_runtime');
    try {
      const unwritten = await server.ask();
      expect(unwritten.answer).toEqual(written.answer);
      expect(await events(unwritten.requestId)).toEqual([]);
      expect(ofEvent(server.logs, 'audit-failed')).toMatchObject([
        { requestId: unwritten.requestId, tenantId, route: 'test.thing.read', code: '42501' },
      ]);
    } finally {
      await superuser.query('GRANT INSERT ON app.audit_event TO app_runtime');
    }
    await server.close();
  });

  it('is answered 403 within the time of the ports when the pool gives no connection', async () => {
    const server = await serving({}, { poolSize: 1 });
    const release = Promise.withResolvers<undefined>();
    const taken = Promise.withResolvers<undefined>();
    const holder = server.db.withTenantTx(server.contextOf(newId()), async () => {
      taken.resolve(undefined);
      await release.promise;
    });
    await taken.promise;
    const before = performance.now();
    const { answer, requestId } = await server.ask();
    const waited = performance.now() - before;
    expect(answer).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(waited).toBeGreaterThan(PORT_LIMIT - 100);
    expect(waited).toBeLessThan(PORT_LIMIT + 1_500);
    expect(await events(requestId)).toEqual([]);
    release.resolve(undefined);
    await holder;
    // The write was not cancelled: it gets its connection now.
    await vi.waitFor(async () => {
      expect(await events(requestId)).toEqual([DENIED]);
    });
    await server.close();
  });
});

describe('a refusal without a tenant context', () => {
  const none = () => Promise.resolve(null);
  it.each<[string, Partial<GuardPorts>, number]>([
    ['nobody signed in', { sessions: { resolve: none } }, 401],
    ['no tenant', { tenants: { resolve: none } }, 403],
  ])('writes no event: %s', async (_, change, status) => {
    const server = await serving(change);
    const { answer, requestId } = await server.ask();
    expect(answer.status).toBe(status);
    expect(await events(requestId)).toEqual([]);
    expect(ofEvent(server.logs, 'audit-failed')).toEqual([]);
    await server.close();
  });
});
