/**
 * The server as a process of its own, for the test that nothing secret reaches its output
 * (scripts/ci/__tests__/canary.db.test.ts). Its routes hand the log everything a careless caller
 * could, and fail in every way. With `CANARY_PASSTHROUGH` set the log writes what it is given,
 * without the redaction: the red control of that test.
 */
import { definePermissions } from '@aibos/authz';
import { newId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { defineRoute } from '@aibos/registry';
import { writeSync } from 'node:fs';
import { z } from 'zod';
import { startApi } from '../src/api.ts';
import { endOnUncaught, stderrLog, type Log } from '../src/logging.ts';

const { CANARY_TENANT: tenantId = '', CANARY_USER: userId = '' } = process.env;

/** An error with everything it carries, as a logger without rules would write it. */
const passThrough: Log = (entry) => {
  const whole = (_: string, value: unknown) =>
    value instanceof Error
      ? {
          // Whatever else the error carries, and what `JSON.stringify` would leave out.
          ...Object.fromEntries(Object.entries(value)),
          ...{ name: value.name, message: value.message, stack: value.stack },
        }
      : value;
  writeSync(2, `${JSON.stringify(entry, whole)}\n`);
};
const control = process.env['CANARY_PASSTHROUGH'] !== undefined;
const log = control ? passThrough : stderrLog;
endOnUncaught(control ? passThrough : undefined);

type Tables = {
  'app.org_node': { tenant_id: string; id: string; type: 'legal_entity'; name: string };
};
/** Two roots of one name: PostgreSQL quotes the name in the detail of its error. */
async function twice(tx: TenantTx, name: string) {
  for (let i = 0; i < 2; i++) {
    await tx
      .$extendTables<Tables>()
      .insertInto('app.org_node')
      .values({ tenant_id: tenantId, id: newId(), type: 'legal_entity', name })
      .execute();
  }
}

/** A value that is no id: PostgreSQL quotes it in the message of its error. */
const notAnId = (tx: TenantTx, text: string) =>
  tx
    .$extendTables<Tables>()
    .selectFrom('app.org_node')
    .select('id')
    .where('id', '=', text)
    .execute();

const Done = z.strictObject({ done: z.boolean() });
const Body = z.strictObject({ text: z.string() });
const access = <P extends `${string}.${string}.${string}`>(permission: P) =>
  ({ kind: 'tenant', permission }) as const;

const failing = (kind: string, text: string): Error => {
  switch (kind) {
    case 'named':
      // A name and a code are kept, unless they look like a secret.
      return Object.assign(new Error(text), { name: text, code: text });
    default:
      return Object.assign(new Error(text), { detail: text, hint: text, where: text });
  }
};

/** What the careless routes ask for; no module of the product. */
const TEST_PERMISSIONS = definePermissions({
  module: 'canary',
  entities: ['echo', 'fail', 'denied'].map((resource) => ({
    ...{ resource, table: `app.canary_${resource}`, scopes: ['organization'] as const },
    actions: [{ action: 'create', effect: 'write' as const, description: 'Careless on purpose' }],
  })),
});

const server = await startApi(process.env, {
  log,
  testPermissions: [TEST_PERMISSIONS],
  routes: () => [
    defineRoute({
      id: 'canary.echo.create',
      method: 'POST',
      path: '/api/v1/canary/:segment',
      access: access('canary.echo.create'),
      params: z.strictObject({ segment: z.string() }),
      query: z.strictObject({ q: z.string() }),
      body: Body,
      resourceIds: [{ in: 'params', field: 'segment' }],
      response: Done,
      handler: ({ input }) => {
        log({ event: 'careless', ...input });
        return { done: true };
      },
    }),
    defineRoute({
      id: 'canary.fail.create',
      method: 'POST',
      path: '/api/v1/fail/:kind',
      access: access('canary.fail.create'),
      params: z.strictObject({
        kind: z.enum(['unique', 'cast', 'thrown', 'named', 'reject', 'throw']),
      }),
      body: Body,
      resourceIds: [{ in: 'params', field: 'kind' }],
      response: Done,
      handler: async ({ input, ctx, db }) => {
        const { kind } = input.params as { kind: string };
        const { text } = input.body;
        if (kind === 'unique' || kind === 'cast') {
          try {
            await db.withTenantTx(ctx, async (tx) => {
              if (kind === 'unique') await twice(tx, text);
              else await notAnId(tx, text);
            });
          } catch (error) {
            // Under row-level security PostgreSQL leaves the values out of a unique violation,
            // so the row is handed over too; the message of a failed cast quotes its input.
            log({ event: 'careless', error, ...(kind === 'unique' && { row: { name: text } }) });
            throw error;
          }
        }
        const failure = failing(kind, text);
        if (kind === 'reject') void Promise.reject(failure);
        else if (kind === 'throw') {
          setImmediate(() => {
            throw failure;
          });
        } else {
          log({ event: 'careless', error: failure });
          throw failure;
        }
        return { done: true };
      },
    }),
    defineRoute({
      id: 'canary.denied.create',
      method: 'POST',
      path: '/api/v1/denied',
      access: access('canary.denied.create'),
      body: Body,
      response: Done,
      handler: () => ({ done: true }),
    }),
  ],
  ports: (db) => ({
    sessions: {
      resolve: ({ headers }) => {
        log({ event: 'careless', headers });
        return Promise.resolve({
          ...{ userId: userId as never, sessionId: 'canary' },
          expiresAt: new Date(),
        });
      },
    },
    tenants: {
      resolve: ({ requestId }) =>
        Promise.resolve(
          issueTenantContext(db, {
            tenantId,
            actor: { type: 'human', userId, membershipId: newId() },
            requestId,
          }),
        ),
    },
    policy: {
      assertServes: () => undefined,
      authorize: ({ permission }) =>
        Promise.resolve({ allowed: permission !== 'canary.denied.create', reason: 'canary' }),
    },
  }),
});
process.stderr.write(`canary: listening on port ${String(server.port)}\n`);
