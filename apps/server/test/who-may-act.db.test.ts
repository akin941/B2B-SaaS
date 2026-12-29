/**
 * Who may act in a tenant is asked twice: by a request, as the pre-login role (`accessOf` of
 * packages/identity), and by the worker, as the tenant that a job names (`verifyAgainstDatabase` of
 * packages/events). Neither package can use the other's words, so both are held to one table here.
 */
import { Secret } from '@aibos/config';
import { defineEvent, MembershipId, newId, RequestId, TenantId, UserId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineConsumer, publishEvent } from '@aibos/events';
import { createTenantContextResolver, listMembershipsForUser } from '@aibos/identity';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runWorker } from '../src/worker.ts';

const Asked = defineEvent({ type: 'sample.access.asked', version: 1, payload: z.strictObject({}) });
const QUEUE = 'sample.access';

/** Every state there is; the last test holds the lists to what the database takes. */
const STATES = {
  tenant: ['active', 'suspended'],
  type: ['internal', 'external'],
  membership: ['active', 'inactive'],
  person: ['active', 'disabled'],
} as const;
type State = { readonly [K in keyof typeof STATES]: (typeof STATES)[K][number] };

/** The one table: every combination, and somebody who names the membership of another person. */
interface Case extends State {
  readonly own: boolean;
  readonly allowed: boolean;
}
const CASES: readonly Case[] = STATES.tenant.flatMap((tenant) =>
  STATES.type.flatMap((type) =>
    STATES.membership.flatMap((membership) =>
      STATES.person.flatMap((person) =>
        [true, false].map((own) => ({
          ...{ tenant, type, membership, person, own },
          allowed:
            own && `${tenant} ${type} ${membership} ${person}` === 'active internal active active',
        })),
      ),
    ),
  ),
);

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;
let authDb: AuthDb;
beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  superuser = await scratch.connect('superuser');
  const configFor = (role: 'app_runtime' | 'app_auth') => {
    const connection = localConnection({ role, database: scratch.name });
    const { host = '', port = 0, user = '', password } = connection;
    return { host, port, user, database: scratch.name, password: new Secret(password as string) };
  };
  db = await createDb(configFor('app_runtime'));
  authDb = await createAuthDb(configFor('app_auth'));
  await superuser.query(`SELECT app.create_event_consumer('${QUEUE}', '${Asked.type}')`);
});
afterAll(async () => {
  await Promise.all([db.close(), authDb.close(), superuser.end()]);
  await scratch.drop();
});

const person = async (status: string) => {
  const id = UserId.parse(newId());
  await superuser.query(
    'INSERT INTO app.app_user (id, email, display_name, status) VALUES ($1, $2, $3, $4)',
    [id, `${id}@example.test`, 'P', status],
  );
  return id;
};

/** A tenant of its own for each case, so that nothing but the case says who may act. */
async function prepared(one: Case) {
  const [tenantId, membershipId] = [TenantId.parse(newId()), MembershipId.parse(newId())];
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency, status)
     VALUES ($1, $2, 'T', 'en', 'EUR', $3)`,
    [tenantId, `t-${tenantId}`, one.tenant],
  );
  const member = await person(one.person);
  await superuser.query(
    `INSERT INTO app.membership (tenant_id, id, user_id, type, status) VALUES ($1, $2, $3, $4, $5)`,
    [tenantId, membershipId, member, one.type, one.membership],
  );
  // Who acts: the member, or somebody in the same state who names the member's membership.
  const userId = one.own ? member : await person(one.person);
  const sessionId = newId();
  await superuser.query(
    `INSERT INTO app.active_tenant (session_ref, user_id, tenant_id, membership_id, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
    [sessionId, userId, tenantId, membershipId],
  );
  return { tenantId, membershipId, userId, sessionId };
}

const label = ({ tenant, type, membership, person, own }: State & { own: boolean }) =>
  `tenant ${tenant}, ${type} membership ${membership}, person ${person}, ${own ? 'own' : "another's"}`;

it('says the same for a request and for a job, in every state', async () => {
  expect(CASES).toHaveLength(32);
  expect(CASES.filter(({ allowed }) => allowed)).toHaveLength(1);
  const expected = CASES.map((one) => `${label(one)}: ${String(one.allowed)}`);

  const actors = await Promise.all(CASES.map(prepared));
  const resolver = createTenantContextResolver({ db, authDb });
  const byRequest: string[] = [];
  const listed: string[] = [];
  const jobs: string[] = [];
  for (const [i, one] of CASES.entries()) {
    const actor = actors[i];
    if (!actor) throw new Error('no actor');
    const { tenantId, membershipId, userId, sessionId } = actor;
    const requestId = RequestId.parse(newId());
    const context = await resolver.resolve({ userId, sessionId, requestId });
    byRequest.push(`${label(one)}: ${String(context !== null)}`);
    const memberships = await listMembershipsForUser(authDb, userId);
    const found = memberships.some((each) => each.membershipId === membershipId);
    listed.push(`${label(one)}: ${String(found)}`);
    // As it was published while everything was still in order; the worker asks about now.
    const ctx = issueTenantContext(db, {
      ...{ tenantId, actor: { type: 'human', userId, membershipId }, requestId: newId() },
    });
    jobs.push(await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Asked, {})));
  }

  const handled = new Set<string>();
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const secrets = resolve(repositoryRoot, 'infra/compose/.secrets');
  const { host = '', port = 0 } = localConnection({ role: 'app_runtime' });
  const worker = await runWorker(
    {
      ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name, DB_USER: 'app_runtime' },
      DB_PASSWORD_FILE: resolve(secrets, 'app_runtime_password'),
      DB_QUEUE_PASSWORD_FILE: resolve(secrets, 'app_queue_password'),
    },
    [
      defineConsumer({
        ...{ name: QUEUE, event: Asked },
        handle: (_, { tenantId }) => {
          handled.add(tenantId);
          return Promise.resolve();
        },
      }),
    ],
  );
  try {
    await vi.waitFor(
      async () => {
        const { rows } = await superuser.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pgboss.job
           WHERE id = ANY ($1::uuid[]) AND state IN ('completed', 'failed')`,
          [jobs],
        );
        expect(rows).toEqual([{ n: jobs.length }]);
      },
      { timeout: 150_000, interval: 500 },
    );
  } finally {
    await worker.close();
    vi.restoreAllMocks();
  }
  const byJob = CASES.map(
    (one, i) => `${label(one)}: ${String(handled.has(actors[i]?.tenantId ?? ''))}`,
  );
  expect({ byRequest, listed, byJob }).toEqual({
    ...{ byRequest: expected, listed: expected, byJob: expected },
  });
}, 200_000);

it('knows every state that the database takes', async () => {
  const { rows } = await superuser.query<{ name: string; definition: string }>(
    `SELECT conname::text AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
     WHERE conname = ANY ($1)`,
    [
      [
        'tenant_status_check',
        'membership_type_check',
        'membership_status_check',
        'app_user_status_check',
      ],
    ],
  );
  const taken = Object.fromEntries(
    rows.map(({ name, definition }) => [
      name,
      [...definition.matchAll(/'([a-z]+)'::text/g)].map(([, state]) => state).sort(),
    ]),
  );
  expect(taken).toEqual({
    tenant_status_check: [...STATES.tenant].sort(),
    membership_type_check: [...STATES.type].sort(),
    membership_status_check: [...STATES.membership].sort(),
    app_user_status_check: [...STATES.person].sort(),
  });
});
