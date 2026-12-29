/** What `api` mode makes of its environment: the limits of a session, and when it is ready. */
import { definePermissions } from '@aibos/authz';
import { newId, UserId } from '@aibos/contracts';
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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { startApi, type Api } from '../src/api.ts';
import { writeCatalogue } from '../src/sync-catalogue.ts';

/** What the route of the denial limit asks for; no module of the product. */
const TEST_PERMISSIONS = definePermissions({
  module: 'test',
  entities: [
    {
      ...{ resource: 'denied', table: 'app.denied', scopes: ['organization'] },
      actions: [{ action: 'read', effect: 'read', description: 'Denied to everyone' }],
    },
  ],
});

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  superuser = await scratch.connect('superuser');
  const owner = localConnection({ role: 'app_owner', database: scratch.name });
  await writeCatalogue(owner, () => undefined);
});
afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

const secrets = resolve(repositoryRoot, 'infra/compose/.secrets');
/** Straight to PostgreSQL: the pooler would keep connections that a test means to end. */
const env = (): Record<string, string> => {
  const { host = '', port = 0 } = localConnection({ role: 'app_runtime', database: scratch.name });
  return {
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name, DB_USER: 'app_runtime' },
    DB_PASSWORD_FILE: resolve(secrets, 'app_runtime_password'),
    DB_AUTH_PASSWORD_FILE: resolve(secrets, 'app_auth_password'),
    AUTH_SECRET_FILE: resolve(secrets, 'auth_secret'),
    ...{ AUTH_ORIGIN: 'https://app.example.test', HTTP_PORT: '0' },
  };
};
const address = (api: Api, path: string) => `http://127.0.0.1:${String(api.port)}/api/v1${path}`;

describe('the two limits of a session', () => {
  it('are each the number of its own variable', async () => {
    const userId = UserId.parse(newId());
    const Ok = z.strictObject({ ok: z.boolean() });
    const spec = { method: 'GET', response: Ok, handler: () => ({ ok: true }) } as const;
    const api = await startApi(
      {
        ...env(),
        ...{ HTTP_SESSION_REQUESTS_PER_MINUTE: '12', HTTP_SESSION_DENIALS_PER_MINUTE: '3' },
      },
      {
        log: () => undefined,
        testPermissions: [TEST_PERMISSIONS],
        routes: () => [
          defineRoute({
            ...{ ...spec, id: 'test.own', path: '/api/v1/own', access: { kind: 'session' } },
          }),
          defineRoute({
            ...{ ...spec, id: 'test.denied.read', path: '/api/v1/denied' },
            access: { kind: 'tenant', permission: 'test.denied.read' },
          }),
        ],
        ports: (db) => ({
          sessions: {
            // The cookie names the session, so that each number is counted on one of its own.
            resolve: ({ headers }) =>
              Promise.resolve({
                ...{ userId, sessionId: String(headers['cookie']) },
                expiresAt: new Date(Date.now() + 60_000),
              }),
          },
          tenants: {
            resolve: ({ requestId }) => {
              const actor = { type: 'human', userId, membershipId: newId() } as const;
              return Promise.resolve(
                issueTenantContext(db, { tenantId: newId(), actor, requestId }),
              );
            },
          },
        }),
      },
    );
    try {
      const allowed = async (path: string, status: number) => {
        let count = 0;
        for (; count < 40; count++) {
          const reply = await fetch(address(api, path), { headers: { cookie: path } });
          await reply.text();
          if (reply.status !== status) {
            expect(reply.status).toBe(429);
            break;
          }
        }
        return count;
      };
      expect(await allowed('/own', 200)).toBe(12);
      expect(await allowed('/denied', 403)).toBe(3);
    } finally {
      await api.close();
    }
  });
});

describe('ready', () => {
  it.each([
    ['app_runtime', 'app_auth'],
    ['app_auth', 'app_runtime'],
  ])('is only said while %s has its connections, whatever %s has', async (gone, other) => {
    const api = await startApi(env(), { log: () => undefined });
    const ready = async () => (await fetch(address(api, '/health/ready'))).status;
    try {
      expect(await ready()).toBe(200);
      // The one role alone, in this database alone.
      await superuser.query(`REVOKE CONNECT ON DATABASE ${scratch.name} FROM PUBLIC;
                             GRANT CONNECT ON DATABASE ${scratch.name} TO ${other}`);
      const { rows } = await superuser.query<{ usename: string }>(
        `SELECT usename::text, pg_terminate_backend(pid, 5000) FROM pg_stat_activity
         WHERE datname = $1 AND usename = $2`,
        [scratch.name, gone],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(await ready()).toBe(503);
      await superuser.query(`GRANT CONNECT ON DATABASE ${scratch.name} TO PUBLIC`);
      await vi.waitFor(async () => {
        expect(await ready()).toBe(200);
      });
    } finally {
      await superuser.query(`GRANT CONNECT ON DATABASE ${scratch.name} TO PUBLIC;
                             REVOKE CONNECT ON DATABASE ${scratch.name} FROM ${other}`);
      await api.close();
    }
  });
});
