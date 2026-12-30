/** People and memberships, against the real tables and through both kinds of `Db`. */
import { recordPlatformAudit, type PlatformAuditPort } from '@aibos/audit';
import { Secret } from '@aibos/config';
import { MembershipId, newId, TenantId, UserId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { provisionTenant, type Tenant } from '@aibos/platform';
import { sql } from 'kysely';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createMembership,
  createUser,
  findUserByEmail,
  findUserByIdentity,
  listMembershipsForUser,
  setMembershipStatus,
  setUserStatus,
  type Accounts,
  type AuthPort,
  type Membership,
  type User,
} from '../src/index.ts';
import { linkIdentity } from '../src/users.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;
let auth: AuthDb;
let accounts: Accounts;

const configFor = (role: 'app_runtime' | 'app_auth') => {
  const target = { role, database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  return { host, port, user, database: scratch.name, password: new Secret(password as string) };
};

beforeAll(async () => {
  scratch = await createScratchDatabase({
    // membership.home_node_id refers to the organization tree.
    migrationRoots: ['platform', 'audit', 'organization', 'identity', 'authz'].map((name) =>
      resolve(repositoryRoot, `packages/${name}/migrations`),
    ),
  });
  superuser = await scratch.connect('superuser');
  db = await createDb(configFor('app_runtime'));
  auth = await createAuthDb(configFor('app_auth'));
  // Nobody here has a way to sign in, so the port is never asked: accounts.db.test.ts.
  accounts = { db: auth, auth: {} as AuthPort };
});

afterAll(async () => {
  await Promise.all([db.close(), auth.close(), superuser.end()]);
  await scratch.drop();
});

const platformAudit: PlatformAuditPort = {
  record: (entry) => auth.withAuthTx((tx) => recordPlatformAudit(tx, entry)),
  lost: (error) => {
    throw error;
  },
};
const newTenant = (): Promise<Tenant> => {
  const values = { slug: `t-${newId()}`, name: 'A', locale: 'en', baseCurrency: 'EUR' } as const;
  return provisionTenant(db, platformAudit, values);
};
const newUser = (email = `${newId()}@example.test`): Promise<User> =>
  auth.withAuthTx((tx) => createUser(tx, { email, displayName: 'Someone' }));
const inTenant = <T>(
  tenantId: TenantId,
  fn: (tx: TenantTx, ctx: TenantContext) => Promise<T>,
  requestId = newId(),
): Promise<T> => {
  const actor = { type: 'system', name: 'test' } as const;
  const ctx = issueTenantContext(db, { tenantId, actor, requestId });
  return db.withTenantTx(ctx, (tx) => fn(tx, ctx));
};
const join = (tenant: Tenant, user: User): Promise<Membership> =>
  inTenant(tenant.id, (tx, ctx) =>
    createMembership(tx, ctx, { tenantId: tenant.id, userId: user.id }),
  );

describe('a person', () => {
  it('is created once per address, in whatever letter case', async () => {
    const id = newId();
    const user = await newUser(`  ILGI.${id}@Example.TEST `);
    // i, not the dotless ı a Turkish locale makes of a capital I.
    expect(user).toMatchObject({ email: `ilgi.${id}@example.test`, status: 'active', version: 1 });
    await expect(newUser(`ilgi.${id.toUpperCase()}@EXAMPLE.test`)).rejects.toMatchObject({
      code: 'CONFLICT',
      params: { field: 'email' },
    });
    const found = await auth.withAuthTx((tx) => findUserByEmail(tx, `Ilgi.${id}@example.TEST`));
    expect(found).toEqual(user);
    expect(await auth.withAuthTx((tx) => findUserByEmail(tx, 'nobody@example.test'))).toBe(
      undefined,
    );
  });

  it.each([
    '',
    'x',
    'a b@example.test',
    'ılgı@example.test',
    'İlgi@example.test',
    '\u212Aemal@example.test',
    'kemal@example.test\u00A0',
    'kemal\t@example.test',
  ])('is not created for the address %j', async (email) => {
    await expect(newUser(email)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { field: 'email' },
    });
  });

  // The Kelvin sign lower-cases to an ordinary k: the look-up would find another person.
  it('is not looked up by an address that only folds to the stored one', async () => {
    const user = await newUser(`kemal.${newId()}@example.test`);
    const look = (email: string) => auth.withAuthTx((tx) => findUserByEmail(tx, email));
    expect(await look(` ${user.email.toUpperCase()} `)).toEqual(user);
    const call = look(user.email.replace('k', '\u212A'));
    await expect(call).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { field: 'email' },
      message: 'VALIDATION_FAILED',
    });
  });

  it.each([
    ['email', `'Upper@example.test'`, 'app_user_email_check'],
    ['email', `U&'\\212Aemal@example.test'`, 'app_user_email_check'],
    ['email', `U&'\\0131lgi@example.test'`, 'app_user_email_check'],
    ['email', `E'tab\t@example.test'`, 'app_user_email_check'],
    ['email', `'a@example.test '`, 'app_user_email_check'],
    ['email', `' a@example.test'`, 'app_user_email_check'],
    ['display_name', `''`, 'app_user_display_name_check'],
    ['status', `'gone'`, 'app_user_status_check'],
    ['auth_issuer', `'only-one-of-two'`, 'app_user_auth_check'],
    ['auth_subject', `'only-one-of-two'`, 'app_user_auth_check'],
  ])('has no %s = %s in the database either', async (column, value, constraint) => {
    const { id } = await newUser();
    const text = `UPDATE app.app_user SET ${column} = ${value} WHERE id = $1`;
    await expect(superuser.query(text, [id])).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('is found by the identity that was linked, which is never replaced or shared', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const identity = { issuer: 'https://issuer.example.test', subject: newId() };
    const find = (issuer: string, subject: string) =>
      auth.withAuthTx((tx) => findUserByIdentity(tx, issuer, subject));
    const emails = new Map([user, other].map(({ id, email }) => [id, email]));
    const link = (id: UserId, change: Partial<typeof identity> = {}) =>
      linkIdentity(auth, id, { ...identity, email: emails.get(id) ?? '', ...change }, newId());

    expect(await find(identity.issuer, identity.subject)).toBe(undefined);
    const linked = await link(user.id);
    expect(linked).toEqual({ ...user, version: 2 });
    expect(await find(identity.issuer, identity.subject)).toEqual(linked);
    expect(await find('https://other.example.test', identity.subject)).toBe(undefined);

    await expect(link(other.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      params: { field: 'identity' },
    });
    await expect(link(user.id, { subject: 'another' })).rejects.toMatchObject({
      code: 'CONFLICT',
      params: { field: 'userId' },
    });
    await expect(link(UserId.parse(newId()), { subject: 'free' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(link(other.id, { subject: '' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    // The same subject of another issuer is another identity.
    await link(other.id, { issuer: 'https://other.example.test' });
  });

  it('changes status only from the version the caller has seen', async () => {
    const user = await newUser();
    const set = (id: UserId, version: number) => setUserStatus(accounts, id, version, 'disabled');
    expect(await set(user.id, 1)).toEqual({ ...user, status: 'disabled', version: 2 });
    await expect(set(user.id, 1)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(set(UserId.parse(newId()), 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('a membership', () => {
  let [a, b] = [] as unknown as [Tenant, Tenant];
  let user: User;
  beforeEach(async () => {
    [a, b] = [await newTenant(), await newTenant()];
    user = await newUser();
  });

  it('exists once per tenant and person, and the person may be in two tenants', async () => {
    const first = await join(a, user);
    expect(first).toMatchObject({ tenantId: a.id, userId: user.id, status: 'active', version: 1 });
    await expect(join(a, user)).rejects.toMatchObject({ code: 'CONFLICT' });
    const second = await join(b, user);
    expect(await listMembershipsForUser(auth, user.id)).toEqual(
      [
        { membershipId: first.id, tenantId: a.id, slug: a.slug, name: a.name },
        { membershipId: second.id, tenantId: b.id, slug: b.slug, name: b.name },
      ].sort((x, y) => (x.slug < y.slug ? -1 : 1)),
    );
  });

  it('is not made in another tenant, nor for a person who does not exist', async () => {
    const elsewhere = inTenant(a.id, (tx, ctx) =>
      createMembership(tx, ctx, { tenantId: b.id, userId: user.id }),
    );
    await expect(elsewhere).rejects.toThrow('row-level security');
    const nobody = inTenant(a.id, (tx, ctx) =>
      createMembership(tx, ctx, { tenantId: a.id, userId: UserId.parse(newId()) }),
    );
    await expect(nobody).rejects.toMatchObject({ code: 'NOT_FOUND', params: { field: 'userId' } });
    // A context of a tenant that is not there: nothing is wrong with the person.
    const gone = TenantId.parse(newId());
    const nowhere = inTenant(gone, (tx, ctx) =>
      createMembership(tx, ctx, { tenantId: gone, userId: user.id }),
    );
    await expect(nowhere).rejects.toMatchObject({
      code: 'NOT_FOUND',
      params: { field: 'tenantId' },
    });
    expect(await listMembershipsForUser(auth, user.id)).toEqual([]);
  });

  it('changes only at the version the caller has seen, and only in its own tenant', async () => {
    const { id } = await join(a, user);
    const set = (tenant: Tenant, member: MembershipId, version: number) =>
      inTenant(tenant.id, (tx, ctx) => setMembershipStatus(tx, ctx, member, version, 'inactive'));
    await expect(set(b, id, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(set(a, id, 2)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await set(a, id, 1)).toMatchObject({ id, status: 'inactive', version: 2 });
    await expect(set(a, MembershipId.parse(newId()), 1)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('is not made active again on an archived home node, and says why', async () => {
    const tenant = await newTenant();
    const [nodeId, member] = [newId(), await join(tenant, user)];
    await inTenant(tenant.id, (tx, ctx) => setMembershipStatus(tx, ctx, member.id, 1, 'inactive'));
    await superuser.query(
      `INSERT INTO app.org_node (tenant_id, id, type, name, status)
       VALUES ($1, $2, 'legal_entity', 'Closed', 'archived')`,
      [tenant.id, nodeId],
    );
    await superuser.query('UPDATE app.membership SET home_node_id = $1 WHERE id = $2', [
      nodeId,
      member.id,
    ]);
    const refusedRequest = newId();
    const again = inTenant(
      tenant.id,
      (tx, ctx) => setMembershipStatus(tx, ctx, member.id, 2, 'active'),
      refusedRequest,
    );
    await expect(again).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_FAILED',
      params: { reason: 'org.home_node_archived' },
    });
    // What was refused is not recorded as done: the two events before it are all there are.
    const { rows } = await superuser.query<{ action_key: string; request_id: string }>(
      'SELECT action_key, request_id FROM app.audit_event WHERE resource_id = $1 ORDER BY 1',
      [member.id],
    );
    expect(rows.map((row) => row.action_key)).toEqual([
      'membership.create',
      'membership.set_status',
    ]);
    expect(rows.map((row) => row.request_id)).not.toContain(refusedRequest);
  });

  it.each<[string, (made: Membership) => Promise<unknown>, (made: Membership) => Promise<unknown>]>(
    [
      [
        'an inactive membership',
        ({ id }) => inTenant(a.id, (tx, ctx) => setMembershipStatus(tx, ctx, id, 1, 'inactive')),
        ({ id }) => inTenant(a.id, (tx, ctx) => setMembershipStatus(tx, ctx, id, 2, 'active')),
      ],
      [
        'a disabled person',
        () => setUserStatus(accounts, user.id, 1, 'disabled'),
        () => setUserStatus(accounts, user.id, 2, 'active'),
      ],
      ...(
        [
          ['a suspended tenant', 'app.tenant', 'status', 'suspended', 'active'],
          ['an external membership', 'app.membership', 'type', 'external', 'internal'],
        ] as const
      ).map(
        ([title, table, column, off, on]): [
          string,
          () => Promise<unknown>,
          () => Promise<unknown>,
        ] => {
          const set = (value: string) =>
            superuser.query(
              `UPDATE ${table} SET ${column} = $1 WHERE ${table === 'app.tenant' ? 'id' : 'tenant_id'} = $2`,
              [value, a.id],
            );
          return [title, () => set(off), () => set(on)];
        },
      ),
    ],
  )('is no access any more with %s', async (_, off, on) => {
    const made = await join(a, user);
    const listed = async () => (await listMembershipsForUser(auth, user.id)).map((m) => m.tenantId);
    expect(await listed()).toEqual([a.id]);
    await off(made);
    expect(await listed()).toEqual([]);
    await on(made);
    expect(await listed()).toEqual([a.id]);
  });
});

describe('app_runtime in a tenant', () => {
  it('sees the people of its tenant, one of another tenant too among them, and nobody else', async () => {
    const [a, b] = [await newTenant(), await newTenant()];
    const [onlyA, both, onlyB] = [await newUser(), await newUser(), await newUser()];
    await newUser();
    for (const user of [onlyA, both]) await join(a, user);
    for (const user of [both, onlyB]) await join(b, user);
    const people = (tenant: Tenant) =>
      inTenant(tenant.id, async (tx) => {
        const { rows } = await sql<{ id: string }>`SELECT id FROM app.app_user`.execute(tx);
        return rows.map(({ id }) => id).sort();
      });
    expect(await people(a)).toEqual([onlyA.id, both.id].sort());
    expect(await people(b)).toEqual([both.id, onlyB.id].sort());
    expect(await people(await newTenant())).toEqual([]);

    const tenants = await inTenant(a.id, (tx) => sql`SELECT id FROM app.tenant`.execute(tx));
    expect(tenants.rows).toEqual([{ id: a.id }]);
  });

  it('reads of a person who they are here, and not how they sign in', async () => {
    const tenant = await newTenant();
    const user = await newUser();
    await join(tenant, user);
    const { rows } = await inTenant(tenant.id, (tx) =>
      sql`SELECT id, email, display_name, status FROM app.app_user`.execute(tx),
    );
    expect(rows).toHaveLength(1);
    for (const column of ['auth_issuer', 'auth_subject', 'version', '*'] as const) {
      const query = {
        auth_issuer: sql`SELECT auth_issuer FROM app.app_user`,
        auth_subject: sql`SELECT auth_subject FROM app.app_user`,
        version: sql`SELECT version FROM app.app_user`,
        '*': sql`SELECT * FROM app.app_user`,
      }[column];
      const call = inTenant(tenant.id, (tx) => query.execute(tx));
      await expect(call, column).rejects.toMatchObject({ code: '42501' });
    }
  });

  it.each([
    sql`INSERT INTO app.app_user (id, email, display_name) VALUES (${newId()}, 'a@b.test', 'x')`,
    sql`UPDATE app.app_user SET status = 'disabled'`,
    sql`DELETE FROM app.app_user`,
    sql`UPDATE app.membership SET user_id = ${newId()}`,
    sql`UPDATE app.membership SET tenant_id = ${newId()}`,
    sql`UPDATE app.membership SET id = ${newId()}`,
    sql`UPDATE app.membership SET type = 'external'`,
    sql`DELETE FROM app.membership`,
    sql`DELETE FROM app.tenant`,
    sql`UPDATE app.tenant SET status = 'active'`,
    sql`UPDATE app.tenant SET slug = 'other'`,
    sql`UPDATE app.tenant SET base_currency = 'EUR'`,
    sql`UPDATE app.tenant SET id = ${newId()}`,
  ])(
    'has no privilege for what no service of a tenant does, suspended or not: %#',
    async (statement) => {
      const tenant = await newTenant();
      await join(tenant, await newUser());
      const call = () => inTenant(tenant.id, (tx) => statement.execute(tx));
      await expect(call()).rejects.toMatchObject({ code: '42501' });
      await expect(call()).rejects.toThrow('permission denied');
      await superuser.query(`UPDATE app.tenant SET status = 'suspended' WHERE id = $1`, [
        tenant.id,
      ]);
      await expect(call()).rejects.toThrow('permission denied');
      // What it may change, it can: the refusals above are about the columns.
      await inTenant(tenant.id, (tx) =>
        sql`UPDATE app.tenant SET name = 'New', locale = 'tr', version = 2, updated_at = now()`.execute(
          tx,
        ),
      );
      const { rows } = await superuser.query('SELECT name, status FROM app.tenant WHERE id = $1', [
        tenant.id,
      ]);
      expect(rows).toEqual([{ name: 'New', status: 'suspended' }]);
    },
  );
});

describe('a missing WHERE on the sign-in path', () => {
  const disabled = async () =>
    (
      await superuser.query<{ id: string }>(
        `SELECT id FROM app.app_user WHERE status = 'disabled' OR auth_subject IS NOT NULL ORDER BY id`,
      )
    ).rows.map(({ id }) => id);
  const everybody = sql`UPDATE app.app_user SET status = 'disabled'`;

  it('changes nobody where nobody is named, and only the person who is', async () => {
    const [x, y] = [await newUser(), await newUser()];
    const before = await disabled();
    const none = await auth.withAuthTx((tx) => everybody.execute(tx));
    expect(none.numAffectedRows).toBe(0n);
    expect(await disabled()).toEqual(before);

    const link = await auth.withUserTx(x.id, (tx) =>
      sql`UPDATE app.app_user SET auth_issuer = 'i', auth_subject = 's' WHERE id = ${y.id}`.execute(
        tx,
      ),
    );
    expect(link.numAffectedRows).toBe(0n);
    expect(await disabled()).toEqual(before);

    const one = await auth.withUserTx(x.id, (tx) => everybody.execute(tx));
    expect(one.numAffectedRows).toBe(1n);
    expect(await disabled()).toEqual([...before, x.id].sort());
  });

  it.each([
    sql`UPDATE app.app_user SET id = ${newId()}`,
    sql`UPDATE app.app_user SET email = 'other@example.test'`,
    sql`UPDATE app.app_user SET display_name = 'Other'`,
  ])('changes neither the key nor the address: %#', async (statement) => {
    const { id } = await newUser();
    const call = auth.withUserTx(id, (tx) => statement.execute(tx));
    await expect(call).rejects.toMatchObject({ code: '42501' });
  });
});

describe('the audit of people and memberships', () => {
  const tenantEvents = async (requestId: string) =>
    (
      await superuser.query<Record<string, unknown>>(
        `SELECT tenant_id, action_key, resource_type, resource_id, outcome, field_changes
         FROM app.audit_event WHERE request_id = $1 ORDER BY occurred_at`,
        [requestId],
      )
    ).rows;
  const platformEvents = async (user: { id: string }) =>
    (
      await superuser.query<Record<string, unknown>>(
        `SELECT event_key, outcome, reason_code, request_id FROM app.platform_audit_event
         WHERE user_id = $1 ORDER BY occurred_at`,
        [user.id],
      )
    ).rows;

  it('has a membership that is made, and each change of its status, in its own tenant', async () => {
    const [tenant, user, requestId] = [await newTenant(), await newUser(), newId()];
    const { id } = await inTenant(
      tenant.id,
      async (tx, ctx) => {
        const made = await createMembership(tx, ctx, { tenantId: tenant.id, userId: user.id });
        await setMembershipStatus(tx, ctx, made.id, 1, 'inactive');
        return made;
      },
      requestId,
    );
    const of = { tenant_id: tenant.id, resource_type: 'membership', resource_id: id };
    expect(await tenantEvents(requestId)).toEqual([
      {
        ...{ ...of, action_key: 'membership.create', outcome: 'succeeded' },
        field_changes: [
          { field: 'status', old: null, new: 'active' },
          { field: 'userId', old: null, new: user.id },
        ],
      },
      {
        ...{ ...of, action_key: 'membership.set_status', outcome: 'succeeded' },
        field_changes: [{ field: 'status', old: 'active', new: 'inactive' }],
      },
    ]);
  });

  it('has a person who is made, disabled and let in again, and no address', async () => {
    const user = await newUser();
    const requestId = newId();
    await setUserStatus(accounts, user.id, 1, 'disabled', requestId);
    // What does not change is no event.
    await setUserStatus(accounts, user.id, 2, 'disabled');
    await setUserStatus(accounts, user.id, 3, 'active');
    const events = await platformEvents(user);
    expect(events.map((event) => [event['event_key'], event['reason_code']])).toEqual([
      ['user.created', null],
      ['user.disabled', 'by_admin'],
      ['user.enabled', 'by_admin'],
    ]);
    expect(events[1]?.['request_id']).toBe(requestId);
    expect(JSON.stringify(events)).not.toContain('@');
  });

  it('has the first way to sign in of a person who was made without one', async () => {
    const [user, requestId] = [await newUser(), newId()];
    const credential = { issuer: 'local', subject: newId(), email: user.email };
    await linkIdentity(auth, user.id, credential, requestId);
    const again = linkIdentity(auth, user.id, { ...credential, subject: newId() }, newId());
    await expect(again).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await platformEvents(user)).slice(1)).toEqual([
      {
        ...{ event_key: 'user.credential_given', outcome: 'succeeded', reason_code: null },
        request_id: requestId,
      },
    ]);
  });

  it('is there with the change or not at all', async () => {
    const [tenant, user, other] = [await newTenant(), await newUser(), await newUser()];
    const { id } = await join(tenant, user);
    const platform =
      '(id, event_key, user_id, outcome, reason_code, request_id, client_ip_prefix) ' +
      'ON app.platform_audit_event';
    await superuser.query(`REVOKE INSERT ON app.audit_event FROM app_runtime;
                           REVOKE INSERT ${platform} FROM app_auth`);
    const email = `${newId()}@example.test`;
    try {
      const refused = { code: '42501' };
      await expect(join(tenant, other)).rejects.toMatchObject(refused);
      const leaving = inTenant(tenant.id, (tx, ctx) =>
        setMembershipStatus(tx, ctx, id, 1, 'inactive'),
      );
      await expect(leaving).rejects.toMatchObject(refused);
      await expect(newUser(email)).rejects.toMatchObject(refused);
      const disabling = setUserStatus(accounts, user.id, 1, 'disabled');
      await expect(disabling).rejects.toMatchObject(refused);
      const linking = linkIdentity(
        ...([auth, user.id, { issuer: 'local', subject: newId(), email: user.email }] as const),
        newId(),
      );
      await expect(linking).rejects.toMatchObject(refused);
    } finally {
      const columns =
        'tenant_id, id, actor_type, on_behalf_of, action_key, action_version, resource_type, ' +
        'resource_id, outcome, reason, field_changes, content_refs, request_id, idempotency_key';
      await superuser.query(`GRANT INSERT (${columns}) ON app.audit_event TO app_runtime;
                             GRANT INSERT ${platform} TO app_auth`);
    }
    expect(await listMembershipsForUser(auth, other.id)).toEqual([]);
    expect(await listMembershipsForUser(auth, user.id)).toHaveLength(1);
    expect(await auth.withAuthTx((tx) => findUserByEmail(tx, email))).toBeUndefined();
    const [found] = [await auth.withAuthTx((tx) => findUserByEmail(tx, user.email))];
    expect(found).toMatchObject({ status: 'active', version: 1 });
  });

  it('takes no context but the one that the transaction was opened with', async () => {
    const [tenant, user] = [await newTenant(), await newUser()];
    const call = inTenant(tenant.id, (tx, ctx) =>
      createMembership(tx, { ...ctx }, { tenantId: tenant.id, userId: user.id }),
    );
    await expect(call).rejects.toMatchObject({ problem: 'context' });
    expect(await listMembershipsForUser(auth, user.id)).toEqual([]);
  });
});
