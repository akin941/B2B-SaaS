/**
 * No "503, and then a commit": what a client takes to send its request is not taken from the time
 * of the handler. Real limits, scaled as far as the margin above the pool wait allows.
 */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import { defineRoute } from '@aibos/registry';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer } from '../src/http/server.ts';

const samples = resolve(import.meta.dirname, '../../../packages/testing/fixtures/migrations');

let scratch: ScratchDb;

beforeAll(async () => {
  scratch = await createScratchDatabase({ migrationRoots: [samples] });
});

afterAll(async () => {
  await scratch.drop();
});

type Tables = {
  'app.leak_sample': { tenant_id: string; id: string; code: string; note: string | null };
};

/** A route that inserts one row and then holds its transaction open for `workMs`. */
async function serving(workMs: number, requestTimeoutMs: number) {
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
    transactionTimeoutMs: 4_000,
  });
  const tenantId = newId();
  const userId = newId();
  const context = (requestId: string) =>
    issueTenantContext(db, {
      tenantId,
      actor: { type: 'human', userId, membershipId: newId() },
      requestId,
    });
  const rows = (tx: TenantTx) =>
    tx.$extendTables<Tables>().selectFrom('app.leak_sample').select('id').execute();
  let calls = 0;
  const server = buildServer({
    routes: [
      defineRoute({
        id: 'test.sample.write',
        method: 'POST',
        path: '/api/v1/samples',
        access: { kind: 'tenant', permission: 'test.sample.write' },
        body: z.strictObject({ code: z.string() }),
        response: z.strictObject({ done: z.boolean() }),
        handler: async ({ ctx, db: given, input }) => {
          calls++;
          await given.withTenantTx(ctx, async (tx) => {
            await tx
              .$extendTables<Tables>()
              .insertInto('app.leak_sample')
              .values({ tenant_id: ctx.tenantId, id: newId(), code: input.body.code, note: null })
              .execute();
            await tx
              .selectNoFrom((eb) => eb.fn('pg_sleep', [eb.val(workMs / 1_000)]).as('slept'))
              .execute();
          });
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
      tenants: { resolve: ({ requestId }) => Promise.resolve(context(requestId)) },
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
      headersTimeoutMs: 1_000,
      requestTimeoutMs,
      portTimeoutMs: 1_000,
      transactionTimeoutMs: 4_000,
      handlerMarginMs: 10_001,
      trustedProxies: [],
      allowedOrigins: ['https://app.example.test'],
      requestsPerMinute: 100_000,
      denialsPerMinute: 100_000,
    },
  });
  const listening = await server.listen({ host: '127.0.0.1', port: 0 });

  /** Sends the headers, holds the body back, and returns the status of the answer. */
  const post = (holdMs: number) =>
    new Promise<string>((answered) => {
      const body = JSON.stringify({ code: newId() });
      let received = '';
      const socket = connect(listening, '127.0.0.1', () => {
        socket.write(
          'POST /api/v1/samples HTTP/1.1\r\nHost: x\r\nConnection: close\r\n' +
            'Origin: https://app.example.test\r\n' +
            `Content-Type: application/json\r\nContent-Length: ${String(body.length)}\r\n\r\n`,
        );
        setTimeout(() => {
          if (socket.writable) socket.write(body);
        }, holdMs);
      });
      socket.on('data', (data) => (received += String(data)));
      socket.on('error', () => undefined);
      socket.on('close', () => {
        answered(/^HTTP\/1\.1 (\d{3})/.exec(received)?.[1] ?? 'closed');
      });
    });
  const committed = async () => (await db.withTenantTx(context(newId()), rows)).length;
  const close = async () => {
    await server.close();
    await db.close();
  };
  return { post, committed, close, calls: () => calls };
}

describe('a slow body', () => {
  // 11.5 s of body and 3.5 s of work: more than the handler's 14 s, were they one budget.
  it('leaves the handler its whole time: the client gets the real result', async () => {
    const server = await serving(3_500, 15_000);
    expect(await server.post(11_500)).toBe('200');
    expect(await server.committed()).toBe(1);
    await server.close();
  }, 40_000);

  it('that takes longer than a request may is refused, and nothing is done', async () => {
    const server = await serving(0, 1_000);
    expect(await server.post(3_000)).toBe('408');
    await new Promise((done) => setTimeout(done, 3_000));
    expect(server.calls()).toBe(0);
    await server.close();
  }, 40_000);
});
