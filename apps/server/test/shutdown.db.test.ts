/** The way out: running requests end before the pool closes, and nothing new is taken. */
import { definePermissions } from '@aibos/authz';
import { newId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineRoute } from '@aibos/registry';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startApi } from '../src/api.ts';
import { collectRoutes, routePackages } from '../src/routes.ts';
import { writeCatalogue } from '../src/sync-catalogue.ts';

/** What the slow route of the handler limit asks for; no module of the product. */
const TEST_PERMISSIONS = definePermissions({
  module: 'test',
  entities: [
    {
      ...{ resource: 'work', table: 'app.work', scopes: ['organization'] },
      actions: [{ action: 'read', effect: 'read', description: 'Work for a while' }],
    },
  ],
});

let scratch: ScratchDb;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  const owner = localConnection({ role: 'app_owner', database: scratch.name });
  await writeCatalogue(owner, () => undefined);
});

afterAll(async () => {
  await scratch.drop();
});

const secrets = resolve(import.meta.dirname, '../../../infra/compose/.secrets');

function env(): Record<string, string> {
  const { host = '', port = 0 } = localConnection({ role: 'app_runtime', database: scratch.name });
  return {
    DB_HOST: host,
    DB_PORT: String(port),
    DB_NAME: scratch.name,
    DB_USER: 'app_runtime',
    DB_PASSWORD_FILE: resolve(secrets, 'app_runtime_password'),
    DB_AUTH_PASSWORD_FILE: resolve(secrets, 'app_auth_password'),
    AUTH_SECRET_FILE: resolve(secrets, 'auth_secret'),
    AUTH_ORIGIN: 'https://app.example.test',
    HTTP_PORT: '0',
  };
}

describe('shutdown', () => {
  it('finishes a running request before it closes the pool', async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    let ping: () => Promise<void> = () => Promise.reject(new Error('not started'));
    const api = await startApi(env(), {
      routes: (dependencies) => {
        ping = dependencies.ping;
        return [
          ...collectRoutes(routePackages(dependencies)),
          defineRoute({
            id: 'test.slow',
            method: 'GET',
            path: '/api/v1/slow',
            access: { kind: 'public', reason: 'test' },
            response: z.strictObject({ done: z.boolean() }),
            handler: async () => {
              entered.resolve(undefined);
              await release.promise;
              // The pool is still there for the running request.
              await ping();
              return { done: true };
            },
          }),
        ];
      },
    });
    const address = `http://127.0.0.1:${String(api.port)}`;
    const running = fetch(`${address}/api/v1/slow`);
    await entered.promise;
    let closed = false;
    const closing = api.close().then(() => (closed = true));
    await new Promise((done) => setTimeout(done, 200));
    expect(closed).toBe(false);
    await expect(fetch(`${address}/api/v1/health/live`)).rejects.toThrow();
    release.resolve(undefined);
    const reply = await running;
    expect([reply.status, await reply.json()]).toEqual([200, { done: true }]);
    const answered = performance.now();
    await closing;
    expect(performance.now() - answered).toBeLessThan(5_000);
    await expect(ping()).rejects.toThrow('closed');
  });
});

describe('the limits of a handler', () => {
  it('come from the transaction limit that the database gate is given', async () => {
    const userId = newId();
    const api = await startApi(
      { ...env(), DB_TRANSACTION_TIMEOUT_MS: '1000', HTTP_HANDLER_MARGIN_MS: '10001' },
      {
        testPermissions: [TEST_PERMISSIONS],
        ports: (db) => ({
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
        }),
        routes: () => [
          defineRoute({
            id: 'test.work.read',
            method: 'GET',
            path: '/api/v1/work',
            access: { kind: 'tenant', permission: 'test.work.read' },
            response: z.strictObject({ done: z.boolean() }),
            handler: async ({ ctx, db }) => {
              // Six statements of 0.3 s: each within its limit, together past the transaction's.
              await db.withTenantTx(ctx, async (tx) => {
                for (let i = 0; i < 6; i++) {
                  await tx
                    .selectNoFrom((eb) => eb.fn('pg_sleep', [eb.val(0.3)]).as('slept'))
                    .execute();
                }
              });
              return { done: true };
            },
          }),
        ],
      },
    );
    expect(api.handlerTimeoutMs).toBe(1_000 + 10_001);
    const reply = await fetch(`http://127.0.0.1:${String(api.port)}/api/v1/work`);
    expect(reply.status).toBe(503);
    await api.close();
  });
});
