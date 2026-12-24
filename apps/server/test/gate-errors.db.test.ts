/** The real errors of the database gate, through the server: what a client may retry. */
import { Secret } from '@aibos/config';
import { ErrorBody, newId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { createDb, issueTenantContext, type DbConfig } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import { defineRoute } from '@aibos/registry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer } from '../src/http/server.ts';

let scratch: ScratchDb;

beforeAll(async () => {
  scratch = await createScratchDatabase();
});

afterAll(async () => {
  await scratch.drop();
});

const sleep = (tx: TenantTx, seconds: number) =>
  tx.selectNoFrom((eb) => eb.fn('pg_sleep', [eb.val(seconds)]).as('slept')).execute();
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server with one tenant route that does `work` in a transaction. */
async function serving(work: (tx: TenantTx) => Promise<unknown>, limits: Partial<DbConfig> = {}) {
  const {
    host = '',
    port = 0,
    user = '',
    password,
  } = localConnection({
    role: 'app_runtime',
    database: scratch.name,
  });
  const db = await createDb({
    ...{ host, port, user, database: scratch.name, password: new Secret(password as string) },
    ...limits,
  });
  const userId = newId();
  const app = buildServer({
    routes: [
      defineRoute({
        id: 'test.work.read',
        method: 'GET',
        path: '/api/v1/work',
        access: { kind: 'tenant', permission: 'test.work.read' },
        response: z.strictObject({ done: z.boolean() }),
        handler: async ({ ctx, db: given }) => {
          await given.withTenantTx(ctx, work);
          return { done: true };
        },
      }),
    ],
    ports: {
      limited: () => Promise.resolve(),
      sessions: {
        resolve: () =>
          Promise.resolve({ userId: userId as never, sessionId: 's', expiresAt: new Date() }),
      },
      tenants: {
        resolve: ({ requestId }) =>
          Promise.resolve(
            issueTenantContext(db, {
              tenantId: newId(),
              actor: { type: 'human', userId, membershipId: newId() },
              requestId,
            }),
          ),
      },
      policy: {
        assertServes: () => undefined,
        authorize: () => Promise.resolve({ allowed: true, reason: 'test' }),
      },
      db,
      log: () => undefined,
    },
    config: {
      bodyLimitBytes: 1_000,
      maxJsonDepth: 8,
      headersTimeoutMs: 10_000,
      requestTimeoutMs: 15_000,
      portTimeoutMs: 15_000,
      transactionTimeoutMs: limits.transactionTimeoutMs ?? 60_000,
      handlerMarginMs: 15_000,
      trustedProxies: [],
      allowedOrigins: ['https://app.example.test'],
      requestsPerMinute: 100_000,
      denialsPerMinute: 100_000,
    },
  });
  const request = async () => {
    const reply = await app.inject({ url: '/api/v1/work' });
    const code = reply.statusCode === 200 ? undefined : ErrorBody.parse(reply.json()).error.code;
    return [reply.statusCode, code, reply.headers['retry-after']];
  };
  const close = async () => {
    await app.close();
    await db.close();
  };
  return { request, close };
}

const OK = [200, undefined, undefined];
// After a handler has run there is no invitation to try again.
const UNAVAILABLE = [503, 'UNAVAILABLE', undefined];

describe('a tenant route', () => {
  it('runs its transaction with the context of the request', async () => {
    const server = await serving((tx) => sleep(tx, 0));
    expect(await server.request()).toEqual(OK);
    await server.close();
  });

  it.each<[string, (tx: TenantTx) => Promise<unknown>, Partial<DbConfig>]>([
    ['the statement limit', (tx) => sleep(tx, 2), { statementTimeoutMs: 100 }],
    ['the idle limit, waiting', () => later(1_000), { idleInTransactionTimeoutMs: 100 }],
    [
      'the idle limit, then a query',
      async (tx) => {
        await later(300);
        await sleep(tx, 0);
      },
      { idleInTransactionTimeoutMs: 100 },
    ],
    [
      'the transaction limit',
      async (tx) => {
        for (let i = 0; i < 20; i++) await sleep(tx, 0.1);
      },
      { transactionTimeoutMs: 500 },
    ],
    [
      'the transaction limit, waiting',
      () => later(1_500),
      { transactionTimeoutMs: 500, idleInTransactionTimeoutMs: 1_000 },
    ],
  ])('answers 503 after %s', async (_, work, limits) => {
    const server = await serving(work, limits);
    expect(await server.request()).toEqual(UNAVAILABLE);
    await server.close();
  });

  it('answers 503 when the pool has no free connection', async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const server = await serving(
      () => {
        entered.resolve(undefined);
        return release.promise;
      },
      { poolSize: 1, idleInTransactionTimeoutMs: 60_000 },
    );
    const first = server.request();
    // It holds the only connection now.
    await entered.promise;
    expect(await server.request()).toEqual(UNAVAILABLE);
    release.resolve(undefined);
    expect(await first).toEqual(OK);
    await server.close();
  });

  it('answers 500 to a statement that fails for another reason', async () => {
    const server = await serving(async (tx) => {
      await tx.selectNoFrom((eb) => eb.fn('no_such_function', []).as('x')).execute();
    });
    expect(await server.request()).toEqual([500, 'INTERNAL', undefined]);
    await server.close();
  });
});
