/** The active tenant of a session: who reaches the rows, and what a context is made of. */
import { recordPlatformAudit } from '@aibos/audit';
import { newId, RequestId, TenantId, UserId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { provisionTenant } from '@aibos/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chooseTenant, findActiveTenant, forgetTenants } from '../src/active-tenant.ts';
import {
  createMembership,
  createTenantContextResolver,
  createUser,
  setMembershipStatus,
} from '../src/index.ts';
import { openTestDatabase, randomEmail, type TestDatabase } from './support/database.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(async () => {
  await database.close();
});

type Tables = { 'app.active_tenant': { session_ref: string; user_id: string } };
const HOUR = 60 * 60_000;
const session = (userId: UserId, sessionId = newId(), lifeMs = HOUR) => ({
  ...{ userId, sessionId, expiresAt: new Date(Date.now() + lifeMs) },
});

async function tenant() {
  const { db, auth } = database;
  const audit = {
    record: (entry: Parameters<typeof recordPlatformAudit>[1]) =>
      auth.withAuthTx((tx) => recordPlatformAudit(tx, entry)),
    lost: (error: unknown) => {
      throw error;
    },
  };
  const { id } = await provisionTenant(db, audit, {
    ...{ slug: `t-${newId()}`, name: 'A', locale: 'en', baseCurrency: 'EUR' },
  });
  const context = issueTenantContext(db, {
    ...{ tenantId: id, actor: { type: 'system', name: 'test' }, requestId: newId() },
  });
  const join = async (userId: UserId) => {
    const membership = await db.withTenantTx(context, (tx) =>
      createMembership(tx, context, { tenantId: id, userId }),
    );
    return { tenantId: id, membershipId: membership.id };
  };
  return { id, context, join };
}
const person = async (): Promise<UserId> => {
  const input = { email: randomEmail(), displayName: 'P' };
  return (await database.auth.withAuthTx((tx) => createUser(tx, input))).id;
};
const rowsOf = async (userId: UserId) =>
  (
    await database.superuser.query<Record<string, unknown>>(
      'SELECT * FROM app.active_tenant WHERE user_id = $1',
      [userId],
    )
  ).rows;

describe('the rows of app.active_tenant', () => {
  const refused = { code: '42501' };

  it('are of no use to app_runtime, whatever the statement', async () => {
    const client = await database.scratch.connect('app_runtime');
    const { context, join } = await tenant();
    const userId = await person();
    const chosen = await join(userId);
    const own = session(userId);
    await database.auth.withUserTx(userId, (tx) => chooseTenant(tx, own, chosen));
    try {
      for (const sql of [
        'SELECT 1 FROM app.active_tenant',
        'SELECT session_ref FROM app.active_tenant',
        `UPDATE app.active_tenant SET selected_at = now()`,
        'DELETE FROM app.active_tenant',
        `INSERT INTO app.active_tenant (session_ref) VALUES ('x')`,
        'TRUNCATE app.active_tenant',
      ]) {
        await expect(client.query(sql), sql).rejects.toMatchObject(refused);
      }
    } finally {
      await client.end();
    }
    // Nor in a transaction of the very tenant that the row names.
    const read = database.db.withTenantTx(context, (tx) =>
      tx.$extendTables<Tables>().selectFrom('app.active_tenant').select('session_ref').execute(),
    );
    await expect(read).rejects.toMatchObject(refused);
    expect(await rowsOf(userId)).toHaveLength(1);
  });

  it('are those of the person a transaction of app_auth is for, and nobody else’s', async () => {
    const { join } = await tenant();
    const [x, y] = [await person(), await person()];
    const [ofX, ofY] = [await join(x), await join(y)];
    const [own, foreign] = [session(x), session(y)];
    const { auth } = database;
    await auth.withUserTx(x, (tx) => chooseTenant(tx, own, ofX));
    await auth.withUserTx(y, (tx) => chooseTenant(tx, foreign, ofY));
    const before = await rowsOf(y);

    // By the functions, with the name of the other session or person.
    const found = await auth.withUserTx(x, (tx) => findActiveTenant(tx, foreign));
    expect(found).toBeUndefined();
    expect(
      await auth.withUserTx(x, (tx) => findActiveTenant(tx, { ...foreign, userId: x })),
    ).toBeUndefined();
    await auth.withUserTx(x, (tx) => forgetTenants(tx, y, [foreign.sessionId]));
    await expect(
      auth.withUserTx(x, (tx) => chooseTenant(tx, session(y), ofY)),
    ).rejects.toMatchObject(refused);
    // Taking over the session of the other one, by its name.
    await expect(
      auth.withUserTx(x, (tx) => chooseTenant(tx, { ...own, sessionId: foreign.sessionId }, ofX)),
    ).rejects.toMatchObject(refused);
    expect(await rowsOf(y)).toEqual(before);

    // By statements that forget their condition.
    await expect(
      auth.withUserTx(x, (tx) =>
        tx.$extendTables<Tables>().updateTable('app.active_tenant').set({ user_id: y }).execute(),
      ),
    ).rejects.toMatchObject(refused);
    await auth.withUserTx(x, async (tx) => {
      const rows = tx.$extendTables<Tables>();
      expect(await rows.selectFrom('app.active_tenant').select('session_ref').execute()).toEqual([
        { session_ref: own.sessionId },
      ]);
      const { numDeletedRows } = await rows.deleteFrom('app.active_tenant').executeTakeFirst();
      expect(numDeletedRows).toBe(1n);
    });
    expect(await rowsOf(y)).toEqual(before);
    expect(await rowsOf(x)).toEqual([]);
  });

  it('name a membership and its own tenant', async () => {
    const [a, b] = [await tenant(), await tenant()];
    const userId = await person();
    const { membershipId } = await a.join(userId);
    const call = database.auth.withUserTx(userId, (tx) =>
      chooseTenant(tx, session(userId), { tenantId: b.id, membershipId }),
    );
    await expect(call).rejects.toMatchObject({ code: '23503' });
  });

  it('are one for each session, and go with it or when it is over', async () => {
    const [a, b] = [await tenant(), await tenant()];
    const userId = await person();
    const [inA, inB] = [await a.join(userId), await b.join(userId)];
    const [one, two, over] = [session(userId), session(userId), session(userId, newId(), -1)];
    const { auth } = database;
    await auth.withUserTx(userId, async (tx) => {
      await chooseTenant(tx, one, inA);
      await chooseTenant(tx, one, inB);
      await chooseTenant(tx, two, inA);
      await chooseTenant(tx, over, inA);
      expect(await findActiveTenant(tx, one)).toEqual(inB);
      expect(await findActiveTenant(tx, two)).toEqual(inA);
      // A session that is over has none, also while the row is there.
      expect(await findActiveTenant(tx, over)).toBeUndefined();
    });
    expect(await rowsOf(userId)).toHaveLength(3);
    await auth.withUserTx(userId, (tx) => forgetTenants(tx, userId, [one.sessionId]));
    expect((await rowsOf(userId)).map((row) => row['session_ref'])).toEqual([two.sessionId]);
    await auth.withUserTx(userId, (tx) => forgetTenants(tx, userId, []));
    expect(await rowsOf(userId)).toHaveLength(1);
  });
});

describe('the context of a request', () => {
  it('is of the row, the person and this request, and there is none once access has ended', async () => {
    const { id, context, join } = await tenant();
    const userId = await person();
    const { tenantId, membershipId } = await join(userId);
    const own = session(userId);
    const { db, auth } = database;
    const resolver = createTenantContextResolver({ db, authDb: auth });
    const resolve = () => resolver.resolve({ ...own, requestId: RequestId.parse(newId()) });
    expect(await resolve()).toBeNull();
    await auth.withUserTx(userId, (tx) => chooseTenant(tx, own, { tenantId, membershipId }));

    const requestId = RequestId.parse(newId());
    const issued = await resolver.resolve({ ...own, requestId });
    expect(issued).toEqual({
      ...{ tenantId: id, requestId },
      actor: { type: 'human', userId, membershipId },
    });
    // One that the database takes.
    if (!issued) throw new Error('no context');
    await db.withTenantTx(issued, () => Promise.resolve());

    const set = (sql: string, value: string) => database.superuser.query(sql, [value]);
    for (const [off, on, of] of [
      [
        `UPDATE app.tenant SET status = 'suspended' WHERE id = $1`,
        `UPDATE app.tenant SET status = 'active' WHERE id = $1`,
        id,
      ],
      [
        `UPDATE app.app_user SET status = 'disabled' WHERE id = $1`,
        `UPDATE app.app_user SET status = 'active' WHERE id = $1`,
        userId,
      ],
      [
        `UPDATE app.membership SET type = 'external' WHERE id = $1`,
        `UPDATE app.membership SET type = 'internal' WHERE id = $1`,
        membershipId,
      ],
    ] as const) {
      await set(off, of);
      expect(await resolve(), off).toBeNull();
      await set(on, of);
      expect(await resolve(), on).not.toBeNull();
    }
    await db.withTenantTx(context, (tx) =>
      setMembershipStatus(tx, context, membershipId, 1, 'inactive'),
    );
    expect(await resolve()).toBeNull();
    expect(TenantId.parse(id)).toBe(tenantId);
  });

  it('is not said to be missing where the database did not answer', async () => {
    const gone = new Error('gone');
    const resolver = createTenantContextResolver({
      db: database.db,
      authDb: { ...database.auth, withUserTx: () => Promise.reject(gone) },
    });
    const call = resolver.resolve({
      ...{ userId: UserId.parse(newId()), sessionId: 's', requestId: RequestId.parse(newId()) },
    });
    await expect(call).rejects.toMatchObject({ code: 'UNAVAILABLE', cause: gone });
  });
});
