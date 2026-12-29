/**
 * Signing in, the active tenant and signing out, over HTTP against the server as `api` mode puts it
 * together, with the two tenants of the fixture. Only the password hashing is a quick one.
 */
import { createInterimPolicy } from '@aibos/authz';
import { Secret } from '@aibos/config';
import { newId, TenantId, UserId, type MembershipId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import {
  createMembership,
  createUser,
  finishUser,
  setMembershipStatus,
  setUserStatus,
  type AuthPort,
  type AuthSettings,
} from '@aibos/identity';
import { createBetterAuthPort } from '@aibos/identity/better-auth';
import { defineRoute } from '@aibos/registry';
import { findForeignCanaries, seedDatabase, type TwoTenantFixture } from '@aibos/testing';
import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { sessionParts } from '../src/api.ts';
import { buildServer, type HttpConfig, type HttpServer } from '../src/http/server.ts';
import type { LogEntry } from '../src/logging.ts';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from '../src/routes.ts';

const ORIGIN = 'https://app.example.test';
const PROXY = '127.0.0.1';
const digest = (password: string) => createHash('sha256').update(password).digest('hex');
type Options = NonNullable<Parameters<typeof createBetterAuthPort>[2]>;
/** In place of 128 MiB and half a second for each sign-in. */
const hashing: NonNullable<Options['hashing']> = {
  hash: (password) => Promise.resolve(digest(password)),
  verify: ({ hash, password }) => Promise.resolve(hash === digest(password)),
};
const SETTINGS: AuthSettings = {
  secret: new Secret(randomBytes(32).toString('hex')),
  ...{ origin: ORIGIN, allowInsecureLoopback: false },
  ...{ idleTimeoutMs: 12 * 60 * 60_000, absoluteTimeoutMs: 7 * 24 * 60 * 60_000 },
  ...{ maxParallelHashes: 2, hashWaitMs: 5_000 },
};
const CONFIG: HttpConfig = {
  ...{ bodyLimitBytes: 10_000, maxJsonDepth: 8, headersTimeoutMs: 10_000 },
  ...{ requestTimeoutMs: 15_000, portTimeoutMs: 5_000, transactionTimeoutMs: 60_000 },
  ...{ handlerMarginMs: 15_000, trustedProxies: [PROXY], allowedOrigins: [ORIGIN] },
  ...{ requestsPerMinute: 600, denialsPerMinute: 30 },
};

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;
let authDb: AuthDb;
let auth: AuthPort;
let fixture: TwoTenantFixture;
const passwords = new Map<string, Secret>();
const logs: LogEntry[] = [];

/** Says which context a request has, however it answers otherwise. */
const probe = defineRoute({
  ...{ id: 'test.context.read', method: 'GET', path: '/api/v1/context' },
  access: { kind: 'tenant', permission: 'platform.tenant.read' },
  query: z.strictObject({ search: z.string().optional() }),
  response: z.strictObject({ tenant: z.string(), user: z.string(), membership: z.string() }),
  handler: ({ ctx }) => {
    if (ctx.actor.type !== 'human') throw new Error('not a person');
    const { userId, membershipId } = ctx.actor;
    return { tenant: ctx.tenantId, user: userId, membership: membershipId };
  },
});
const forbidden = defineRoute({
  ...{ id: 'test.secret.write', method: 'GET', path: '/api/v1/forbidden' },
  access: { kind: 'tenant', permission: 'test.secret.write' },
  response: z.strictObject({}),
  handler: () => ({}),
});

/** The server as `startApi` makes it, with one of its parts replaced where a test says so. */
function serve(
  change: { readonly auth?: AuthPort; readonly authDb?: AuthDb } = {},
  config: Partial<HttpConfig> = {},
): HttpServer {
  const log = (entry: LogEntry) => logs.push(entry);
  const parts = sessionParts({ db, authDb, auth, log, ...change });
  const routes = routePackages({ ping: () => db.ping(), sessions: parts.sessions });
  return buildServer({
    routes: [...collectRoutes(routes), probe, forbidden],
    ports: {
      ...parts.ports,
      policy: createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS }),
      ...{ db, log },
    },
    config: { ...CONFIG, ...config },
  });
}

let server: HttpServer;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  superuser = await scratch.connect('superuser');
  const configFor = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, database: scratch.name, via: 'pooler' } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    return { host, port, user, database: scratch.name, password: new Secret(password as string) };
  };
  db = await createDb(configFor('app_runtime'));
  authDb = await createAuthDb(configFor('app_auth'));
  auth = await createBetterAuthPort(authDb, SETTINGS, { hashing });
  fixture = await seedDatabase({ db, authDb });
  for (const { id, email } of fixture.users) {
    const password = new Secret(randomBytes(18).toString('base64url'));
    passwords.set(email, password);
    await finishUser({ db: authDb, auth }, UserId.parse(id), password);
  }
  server = serve();
});

afterAll(async () => {
  await server.close();
  await Promise.all([db.close(), authDb.close(), superuser.end()]);
  await scratch.drop();
});

let clients = 0;
/** Every one from a place of its own, unless a test is about that. */
const newAddress = () => {
  clients += 1;
  return `10.20.${String(clients >> 8)}.${String(clients & 255)}`;
};

type Reply = Awaited<ReturnType<HttpServer['inject']>>;
interface Ask {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly payload?: object | string;
  readonly headers?: Record<string, string>;
}

/** What a browser keeps and sends by itself. */
class Browser {
  cookie = '';
  readonly address: string;
  readonly #server: HttpServer;

  constructor(of = server, address = newAddress()) {
    this.#server = of;
    this.address = address;
  }

  async ask(url: string, { method = 'GET', payload, headers = {} }: Ask = {}): Promise<Reply> {
    const reply = await this.#server.inject({
      ...{ method, url },
      ...(payload !== undefined && { payload }),
      headers: {
        ...(this.cookie && { cookie: this.cookie }),
        ...{ origin: ORIGIN, 'x-forwarded-for': this.address, ...headers },
      },
    });
    for (const set of [reply.headers['set-cookie'] ?? []].flat()) {
      if (/^__Host-session=[^;]+;/.test(set)) this.cookie = set.split(';')[0] ?? '';
      else if (/^__Host-session=;/.test(set)) this.cookie = '';
    }
    return reply;
  }

  signIn(email: string, password = passwords.get(email)?.reveal() ?? ''): Promise<Reply> {
    return this.ask('/api/v1/session', { method: 'POST', payload: { email, password } });
  }

  choose(membershipId: string): Promise<Reply> {
    return this.ask('/api/v1/session/active-tenant', { method: 'PUT', payload: { membershipId } });
  }
}

const signedIn = async (email: string, of = server) => {
  const browser = new Browser(of);
  const reply = await browser.signIn(email);
  expect(reply.statusCode).toBe(200);
  return browser;
};
const view = (reply: Reply) =>
  reply.json<{
    person: { id: string; email: string; displayName: string };
    memberships: { id: string; tenant: { name: string; slug: string } }[];
    activeMembershipId: string | null;
  }>();
/** The status and the body, without the only part that is of the one request. */
const answerOf = (reply: Reply) => {
  const { error } = reply.json<{ error: { requestId?: string } }>();
  const { requestId, ...rest } = error;
  expect(requestId).toBeDefined();
  return { status: reply.statusCode, error: rest };
};
const requestIdOf = (reply: Reply) =>
  reply.json<{ error: { requestId: string } }>().error.requestId;

const [ACME, BOREA] = ['manager@acme-demo.example', 'manager@borea-demo.example'] as const;
const SHARED = 'shared@example.org';
const tenantOf = (key: string) => {
  const tenant = fixture.tenants.find((each) => each.key === key);
  if (!tenant) throw new Error(`no tenant ${key}`);
  return tenant;
};
const userOf = (email: string) => {
  const user = fixture.users.find((each) => each.email === email);
  if (!user) throw new Error(`no person ${email}`);
  return user;
};
const membershipOf = (email: string, key: string) => {
  const found = fixture.memberships.find(
    ({ userId, tenantId }) => userId === userOf(email).id && tenantId === tenantOf(key).id,
  );
  if (!found) throw new Error(`no membership of ${email}`);
  return found.id;
};
const activeRows = async (email: string) =>
  (
    await superuser.query<{ session_ref: string; tenant_id: string }>(
      `SELECT a.session_ref, a.tenant_id FROM app.active_tenant a
       JOIN app.app_user u ON u.id = a.user_id WHERE u.email = $1`,
      [email],
    )
  ).rows;
const sessionRows = async (email: string) =>
  (
    await superuser.query<{ id: string }>(
      `SELECT s.id FROM auth."session" s JOIN app.app_user u ON u.auth_subject = s."userId"
       WHERE u.email = $1`,
      [email],
    )
  ).rows;
interface EventRow {
  event_key: string;
  outcome: string;
  reason_code: string | null;
  user_id: string | null;
  network: string | null;
}
/** The platform events written while `work` ran. */
async function eventsOf(work: () => Promise<unknown>): Promise<EventRow[]> {
  const ids = async () =>
    (await superuser.query<{ id: string }>('SELECT id FROM app.platform_audit_event')).rows.map(
      ({ id }) => id,
    );
  const before = await ids();
  await work();
  const { rows } = await superuser.query<EventRow>(
    `SELECT event_key, outcome, reason_code, user_id, client_ip_prefix::text AS network
     FROM app.platform_audit_event WHERE id <> ALL ($1::uuid[]) ORDER BY occurred_at`,
    [before],
  );
  return rows;
}
/** A person of their own, for what a test then spoils. */
async function newcomer(...keys: string[]) {
  const email = `${newId()}@example.test`;
  const password = new Secret(randomBytes(18).toString('base64url'));
  const { id } = await authDb.withAuthTx((tx) =>
    createUser(tx, { email, displayName: 'Newcomer' }),
  );
  const user = await finishUser({ db: authDb, auth }, id, password);
  passwords.set(email, password);
  const memberships = [];
  for (const key of keys) {
    const context = systemOf(key);
    memberships.push(
      await db.withTenantTx(context, (tx) =>
        createMembership(tx, context, { tenantId: context.tenantId, userId: user.id }),
      ),
    );
  }
  return { email, user, memberships, ids: memberships.map(({ id }) => id as string) };
}
const systemOf = (key: string) =>
  issueTenantContext(db, {
    tenantId: TenantId.parse(tenantOf(key).id),
    actor: { type: 'system', name: 'test' },
    requestId: newId(),
  });

const setTenant = (key: string, status: 'active' | 'suspended') =>
  superuser.query('UPDATE app.tenant SET status = $1 WHERE id = $2', [status, tenantOf(key).id]);
/** Runs `work` while the tenant is suspended. */
async function suspended<T>(key: string, work: () => Promise<T>): Promise<T> {
  await setTenant(key, 'suspended');
  try {
    return await work();
  } finally {
    await setTenant(key, 'active');
  }
}

/** Ends a membership in acme, as its tenant would. */
const leave = (id: MembershipId) => {
  const context = systemOf('acme_demo');
  return db.withTenantTx(context, (tx) => setMembershipStatus(tx, context, id, 1, 'inactive'));
};

describe('a person of one tenant', () => {
  it.each([
    [ACME, 'acme_demo', 'borea_demo'],
    [BOREA, 'borea_demo', 'acme_demo'],
  ])('%s works there at once, and sees nothing of the other', async (email, own, other) => {
    const browser = new Browser();
    const replies = [
      await browser.signIn(email),
      await browser.ask('/api/v1/session'),
      await browser.ask('/api/v1/tenant'),
      await browser.ask('/api/v1/context'),
    ];
    expect(replies.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200, 200]);
    const { id, name, slug, locale } = tenantOf(own);
    const membership = membershipOf(email, own);
    const user = userOf(email);
    const session = {
      person: { id: user.id, email, displayName: user.displayName },
      memberships: [{ id: membership, tenant: { name, slug } }],
      activeMembershipId: membership,
    };
    expect(replies.map((reply) => reply.json<unknown>())).toEqual([
      ...[session, session, { name, slug, locale }],
      { tenant: id, user: user.id, membership },
    ]);
    const foreign = tenantOf(other);
    for (const { body } of replies) {
      expect(findForeignCanaries(body, own)).toEqual([]);
      for (const text of [foreign.id, foreign.name, foreign.slug]) expect(body).not.toContain(text);
    }
  });
});

describe('a person of two tenants', () => {
  it('has none until they choose, and then exactly the chosen one', async () => {
    const browser = await signedIn(SHARED);
    const session = view(await browser.ask('/api/v1/session'));
    expect(session.memberships.map(({ tenant }) => tenant.slug)).toEqual([
      ...['acme-demo', 'borea-demo'],
    ]);
    expect(session.activeMembershipId).toBeNull();
    expect(answerOf(await browser.ask('/api/v1/tenant'))).toEqual({
      ...{ status: 403, error: { code: 'FORBIDDEN' } },
    });
    for (const [key, other] of [
      ['acme_demo', 'borea_demo'],
      ['borea_demo', 'acme_demo'],
      ['acme_demo', 'borea_demo'],
    ] as const) {
      const membership = membershipOf(SHARED, key);
      const chosen = await browser.choose(membership);
      expect([chosen.statusCode, view(chosen).activeMembershipId]).toEqual([200, membership]);
      const tenant = await browser.ask('/api/v1/tenant');
      expect(tenant.json<{ slug: string }>().slug).toBe(tenantOf(key).slug);
      const context = await browser.ask('/api/v1/context');
      expect(context.json()).toEqual({
        ...{ tenant: tenantOf(key).id, user: userOf(SHARED).id, membership },
      });
      expect(tenant.body + context.body).not.toContain(tenantOf(other).slug);
      expect(tenant.body + context.body).not.toContain(tenantOf(other).id);
    }
  });

  it('has a tenant for each session', async () => {
    const [one, two] = [await signedIn(SHARED), await signedIn(SHARED)];
    await one.choose(membershipOf(SHARED, 'acme_demo'));
    await two.choose(membershipOf(SHARED, 'borea_demo'));
    const slug = async (browser: Browser) =>
      (await browser.ask('/api/v1/tenant')).json<{ slug: string }>().slug;
    expect([await slug(one), await slug(two)]).toEqual(['acme-demo', 'borea-demo']);
    const both = await Promise.all(
      Array.from({ length: 20 }, (_, i) => slug(i % 2 === 0 ? one : two)),
    );
    expect(both).toEqual(Array.from({ length: 20 }, (_, i) => ['acme-demo', 'borea-demo'][i % 2]));
    await two.ask('/api/v1/session', { method: 'DELETE' });
    expect(await slug(one)).toBe('acme-demo');
  });
});

describe('a person of no tenant', () => {
  it.each(['unaffiliated@example.org', 'inactive@example.org'])(
    '%s signs in, and is refused by every tenant route',
    async (email) => {
      const browser = await signedIn(email);
      expect(view(await browser.ask('/api/v1/session'))).toMatchObject({
        ...{ person: { email }, memberships: [], activeMembershipId: null },
      });
      for (const url of ['/api/v1/tenant', '/api/v1/context', '/api/v1/forbidden']) {
        expect((await browser.ask(url)).statusCode).toBe(403);
      }
      expect(await activeRows(email)).toEqual([]);
    },
  );
});

describe('a tenant that is not the person’s', () => {
  it('cannot be chosen, and why not is one answer', async () => {
    const stranger = await newcomer('acme_demo');
    const browser = await signedIn(SHARED);
    await browser.choose(membershipOf(SHARED, 'acme_demo'));
    const answers = [];
    for (const id of [
      membershipOf(ACME, 'acme_demo'),
      membershipOf(BOREA, 'borea_demo'),
      membershipOf('inactive@example.org', 'acme_demo'),
      stranger.ids[0] ?? '',
      tenantOf('borea_demo').id,
      newId(),
    ]) {
      answers.push(answerOf(await browser.choose(id)));
    }
    for (const answer of answers) {
      expect(answer).toEqual({ status: 404, error: { code: 'NOT_FOUND' } });
    }
    // Where they were before.
    const { slug } = (await browser.ask('/api/v1/tenant')).json<{ slug: string }>();
    expect(slug).toBe('acme-demo');
  });

  it('cannot be chosen by the person whose membership there has ended', async () => {
    const { email, ids, memberships } = await newcomer('acme_demo', 'borea_demo');
    const browser = await signedIn(email);
    const [acme] = memberships;
    if (!acme) throw new Error('no membership');
    await leave(acme.id);
    expect(answerOf(await browser.choose(ids[0] ?? ''))).toEqual({
      ...{ status: 404, error: { code: 'NOT_FOUND' } },
    });
    expect((await browser.choose(ids[1] ?? '')).statusCode).toBe(200);
  });

  it('cannot be chosen by its own member while it is suspended', async () => {
    const { email, ids } = await newcomer('acme_demo', 'borea_demo');
    const browser = await signedIn(email);
    await browser.choose(ids[0] ?? '');
    await suspended('borea_demo', async () => {
      const refused = await browser.choose(ids[1] ?? '');
      // As for an id that nobody has.
      const nowhere = await browser.choose(newId());
      expect(answerOf(refused)).toEqual({ status: 404, error: { code: 'NOT_FOUND' } });
      expect(answerOf(refused)).toEqual(answerOf(nowhere));
      const session = view(await browser.ask('/api/v1/session'));
      expect(session.memberships.map(({ id }) => id)).toEqual([ids[0]]);
      expect(session.activeMembershipId).toBe(ids[0]);
    });
    expect((await browser.choose(ids[1] ?? '')).statusCode).toBe(200);
  });

  it('is not reached by a name in a header, the query or the body', async () => {
    const browser = await signedIn(ACME);
    const { id: foreign } = tenantOf('borea_demo');
    const own = tenantOf('acme_demo').id;
    const context = async (url: string, headers: Record<string, string>) =>
      (await browser.ask(url, { headers })).json<{ tenant?: string }>().tenant;
    for (const name of ['tenant_id', 'x-tenant-id', 'x-tenant', 'x-user-id', 'x-actor-id']) {
      expect(await context('/api/v1/context', { [name]: foreign }), name).toBe(own);
    }
    // A query that the route has, with the id of the other tenant in it.
    expect(await context(`/api/v1/context?search=${foreign}`, {})).toBe(own);
    const undeclared = await browser.ask(`/api/v1/context?tenant_id=${foreign}`);
    expect(undeclared.statusCode).toBe(400);
    for (const extra of [{ tenant_id: foreign }, { tenantId: foreign }]) {
      const reply = await browser.ask('/api/v1/session/active-tenant', {
        method: 'PUT',
        payload: { membershipId: membershipOf(ACME, 'acme_demo'), ...extra },
      });
      expect(reply.statusCode).toBe(400);
    }
    expect(await context('/api/v1/context', {})).toBe(own);
  });
});

describe('what is switched off between two requests', () => {
  /** The same cookie, before and after. */
  const between = async (
    change: (one: Awaited<ReturnType<typeof newcomer>>, browser: Browser) => Promise<unknown>,
  ) => {
    const one = await newcomer('acme_demo');
    const browser = await signedIn(one.email);
    const status = async () => [
      (await browser.ask('/api/v1/tenant')).statusCode,
      (await browser.ask('/api/v1/session')).statusCode,
    ];
    expect(await status()).toEqual([200, 200]);
    await change(one, browser);
    return { one, browser, after: await status() };
  };

  it('ends at the next request: the membership', async () => {
    const { after, browser } = await between(({ memberships: [membership] }) => {
      if (!membership) throw new Error('no membership');
      return leave(membership.id);
    });
    expect(after).toEqual([403, 200]);
    // The choice is still there: it is not what lets them in.
    expect(view(await browser.ask('/api/v1/session'))).toMatchObject({
      ...{ memberships: [], activeMembershipId: null },
    });
  });

  it('ends at the next request: the person', async () => {
    const { after } = await between(({ user }) =>
      setUserStatus({ db: authDb, auth }, user.id, user.version, 'disabled'),
    );
    expect(after).toEqual([401, 401]);
  });

  it('ends at the next request: the person, by the database alone', async () => {
    const { after } = await between(({ user }) =>
      superuser.query(`UPDATE app.app_user SET status = 'disabled' WHERE id = $1`, [user.id]),
    );
    expect(after).toEqual([401, 401]);
  });

  it('ends at the next request: the tenant', async () => {
    const { after, browser } = await between(() => setTenant('acme_demo', 'suspended')).finally(
      () => setTenant('acme_demo', 'active'),
    );
    expect(after).toEqual([403, 200]);
    expect((await browser.ask('/api/v1/tenant')).statusCode).toBe(200);
  });

  it('ends at the next request: the session', async () => {
    const { after } = await between(async ({ email }) => {
      const { rows } = await superuser.query<{ subject: string }>(
        'SELECT auth_subject AS subject FROM app.app_user WHERE email = $1',
        [email],
      );
      await auth.revokeAllSessions(rows[0]?.subject ?? '');
    });
    expect(after).toEqual([401, 401]);
  });

  it('gives one answer for a tenant that is suspended, left or never chosen', async () => {
    const [left, never] = [await newcomer('acme_demo'), await newcomer('acme_demo', 'borea_demo')];
    const [one, two, none] = [
      await signedIn(left.email),
      await signedIn(never.email),
      await signedIn('unaffiliated@example.org'),
    ];
    await superuser.query(`UPDATE app.membership SET status = 'inactive' WHERE id = $1`, [
      left.ids[0],
    ]);
    const answers = await Promise.all(
      [one, two, none].map(async (browser) => answerOf(await browser.ask('/api/v1/tenant'))),
    );
    const member = await signedIn(BOREA);
    expect((await member.ask('/api/v1/tenant')).statusCode).toBe(200);
    await suspended('borea_demo', async () => {
      answers.push(answerOf(await member.ask('/api/v1/tenant')));
    });
    expect(answers).toHaveLength(4);
    for (const answer of answers) {
      expect(answer).toEqual({ status: 403, error: { code: 'FORBIDDEN' } });
    }
  });
});

describe('signing in', () => {
  it('sets one cookie, for this host alone, and forbids to keep the answer', async () => {
    const reply = await new Browser().signIn(ACME);
    const [cookie = '', ...more] = [reply.headers['set-cookie'] ?? []].flat();
    expect(more).toEqual([]);
    const [pair, ...attributes] = cookie.split('; ');
    expect(pair).toMatch(/^__Host-session=[^;]{40,}$/);
    expect(attributes.sort()).toEqual([
      ...['HttpOnly', 'Max-Age=604800', 'Path=/', 'SameSite=Lax', 'Secure'],
    ]);
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(reply.body).not.toContain((pair ?? '').split('=')[1]);
  });

  it('makes a new session every time, and never takes one from the client', async () => {
    const browser = await signedIn(ACME);
    const first = browser.cookie;
    await browser.signIn(ACME);
    expect(browser.cookie).not.toBe(first);
    const planted = new Browser();
    planted.cookie = '__Host-session=chosen.by-somebody-else';
    await planted.signIn(ACME);
    expect(planted.cookie).not.toContain('chosen');
  });

  it('is refused in one way, whatever the reason', async () => {
    const disabled = await newcomer('acme_demo');
    await setUserStatus({ db: authDb, auth }, disabled.user.id, disabled.user.version, 'disabled');
    const refusals = [
      await new Browser().signIn(ACME, 'not the password'),
      await new Browser().signIn('nobody@example.test', 'not the password'),
      await new Browser().signIn(disabled.email),
      await new Browser().signIn('no address', 'not the password'),
    ];
    for (const reply of refusals) {
      expect(answerOf(reply)).toEqual({ status: 401, error: { code: 'UNAUTHENTICATED' } });
      expect(reply.headers).not.toHaveProperty('set-cookie');
    }
    const names = refusals.map(({ headers }) => Object.keys(headers).sort().join());
    expect(new Set(names).size).toBe(1);
  });

  it('refuses a body of another form before it costs anything', async () => {
    const good = { email: ACME, password: 'x' };
    for (const payload of [
      ...[{}, { email: ACME }, { ...good, password: '' }, { ...good, password: 'x'.repeat(129) }],
      ...[{ ...good, tenantId: newId() }, { ...good, email: 7 }, [good]],
    ]) {
      const reply = await new Browser().ask('/api/v1/session', { method: 'POST', payload });
      expect(reply.statusCode).toBe(400);
    }
  });

  it('writes nothing secret and no address to the log or the audit', async () => {
    const browser = await signedIn(ACME);
    await new Browser().signIn('canary@example.test', 'canary-password');
    await browser.ask('/api/v1/session', { method: 'DELETE' });
    const { rows } = await superuser.query('SELECT * FROM app.platform_audit_event');
    const written = JSON.stringify([logs, rows]);
    const [, value = ''] = /=(.*)$/.exec((await signedIn(ACME)).cookie) ?? [];
    for (const secret of [
      ...['canary', '@example', '@acme', '__Host-session', browser.address],
      ...[value.slice(0, 20), passwords.get(ACME)?.reveal() ?? ''],
    ]) {
      expect(secret).not.toBe('');
      expect(written).not.toContain(secret);
    }
  });
});

describe('signing out', () => {
  it('ends this session for good, and its tenant with it', async () => {
    const { email } = await newcomer('acme_demo');
    const [browser, other] = [await signedIn(email), await signedIn(email)];
    expect(await activeRows(email)).toHaveLength(2);
    const old = browser.cookie;
    const reply = await browser.ask('/api/v1/session', { method: 'DELETE' });
    expect([reply.statusCode, reply.json()]).toEqual([200, { signedOut: true }]);
    const cleared = [reply.headers['set-cookie'] ?? []].flat();
    expect(cleared.some((cookie) => /^__Host-session=;.*Max-Age=0/i.test(cookie))).toBe(true);
    expect(browser.cookie).toBe('');
    browser.cookie = old;
    for (const url of ['/api/v1/session', '/api/v1/tenant']) {
      const again = await browser.ask(url);
      expect(answerOf(again)).toEqual({ status: 401, error: { code: 'UNAUTHENTICATED' } });
      // Nor does a refusal touch the cookies of whoever asks.
      expect(again.headers).not.toHaveProperty('set-cookie');
    }
    expect(await activeRows(email)).toHaveLength(1);
    expect((await other.ask('/api/v1/tenant')).statusCode).toBe(200);
  });

  it('takes the choices with it whose session is over, at sign-in and at sign-out', async () => {
    const { email, user } = await newcomer('acme_demo');
    const stale = () =>
      superuser.query(
        `INSERT INTO app.active_tenant (session_ref, user_id, tenant_id, membership_id, expires_at)
         SELECT $1, m.user_id, m.tenant_id, m.id, now() - interval '1 second'
         FROM app.membership m WHERE m.user_id = $2`,
        [newId(), user.id],
      );
    await stale();
    const browser = await signedIn(email);
    expect(await activeRows(email)).toHaveLength(1);
    await stale();
    await browser.ask('/api/v1/session', { method: 'DELETE' });
    expect(await activeRows(email)).toEqual([]);
  });
});

describe('a request from elsewhere', () => {
  it.each<[string, Ask & { url: string }]>([
    ['signing in', { url: '/api/v1/session', method: 'POST' }],
    ['signing out', { url: '/api/v1/session', method: 'DELETE' }],
    ['choosing a tenant', { url: '/api/v1/session/active-tenant', method: 'PUT' }],
  ])('changes nothing: %s', async (_, { url, method = 'GET' }) => {
    const { email, ids } = await newcomer('acme_demo', 'borea_demo');
    const browser = await signedIn(email);
    await browser.choose(ids[0] ?? '');
    const payload =
      method === 'POST'
        ? { email, password: passwords.get(email)?.reveal() }
        : method === 'PUT'
          ? { membershipId: ids[1] }
          : undefined;
    const send = (headers: Record<string, string | undefined>, body: Ask['payload'] = payload) =>
      server.inject({
        ...{ method, url, ...(body !== undefined && { payload: body }) },
        headers: {
          ...{ cookie: browser.cookie, 'x-forwarded-for': browser.address },
          ...headers,
        },
      });
    const before = [await activeRows(email), await sessionRows(email)];
    const attempts: [string, Record<string, string | undefined>][] = [
      ['missing', {}],
      ['null', { origin: 'null' }],
      ['wrong', { origin: 'https://evil.example.test' }],
      ['a sister site', { origin: 'https://other.example.test' }],
    ];
    const events = await eventsOf(async () => {
      for (const [name, headers] of attempts) {
        const reply = await send(headers);
        expect(answerOf(reply), name).toEqual({ status: 403, error: { code: 'FORBIDDEN' } });
        expect(reply.headers).not.toHaveProperty('set-cookie');
      }
      // What a form can send without asking us first.
      const types = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
      for (const type of types) {
        const form = { origin: ORIGIN, 'content-type': type };
        const reply = await send(form, JSON.stringify(payload ?? {}));
        expect(reply.statusCode, type).toBe(400);
      }
    });
    expect(events).toEqual([]);
    expect([await activeRows(email), await sessionRows(email)]).toEqual(before);
    expect((await send({ origin: ORIGIN })).statusCode).toBe(200);
  });
});

describe('a cookie that a sister site has planted', () => {
  /** Bytes as they are: `inject` would not send what a browser does. */
  const raw = (port: number, method: string, path: string, cookies: string[]) =>
    new Promise<{ status: number; head: string; body: string }>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = connect(port, '127.0.0.1', () => {
        const lines = [
          ...[`${method} ${path} HTTP/1.1`, 'Host: app.example.test', `Origin: ${ORIGIN}`],
          ...cookies.map((cookie) => `Cookie: ${cookie}`),
          ...['Connection: close', '', ''],
        ];
        socket.write(Buffer.from(lines.join('\r\n'), 'latin1'));
      });
      socket.on('data', (data: Buffer) => chunks.push(data));
      socket.on('error', reject);
      socket.on('close', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const [head = '', body = ''] = text.split('\r\n\r\n');
        resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]), head, body });
      });
    });

  it('is not the session of the victim, whose own is the one that is read and ended', async () => {
    const listening = serve();
    const port = await listening.listen({ host: '127.0.0.1', port: 0 });
    try {
      const { email } = await newcomer('acme_demo');
      const [victim, attacker] = [await signedIn(email), await signedIn(BOREA)];
      for (const planted of [`\xA0${attacker.cookie}`, '\xA0__Host-session=dead.value']) {
        // In one header, first as a longer path is; and in a header of its own.
        for (const cookies of [[`${planted}; ${victim.cookie}`], [planted, victim.cookie]]) {
          const read = await raw(port, 'GET', '/api/v1/session', cookies);
          expect(read.status).toBe(200);
          expect(read.body).toContain(email);
          expect(read.body).not.toContain(BOREA);
        }
        expect((await raw(port, 'GET', '/api/v1/session', [planted])).status).toBe(401);
      }
      // The name itself twice: nobody is signed in, and nobody is told that they are signed out.
      for (const method of ['GET', 'DELETE']) {
        const both = await raw(port, method, '/api/v1/session', [
          `${attacker.cookie}; ${victim.cookie}`,
        ]);
        expect(both.status).toBe(401);
        expect(both.head.toLowerCase()).not.toContain('set-cookie');
      }
      for (const browser of [victim, attacker]) {
        expect((await browser.ask('/api/v1/session')).statusCode).toBe(200);
      }
      const out = await raw(port, 'DELETE', '/api/v1/session', [
        `\xA0${attacker.cookie}; ${victim.cookie}`,
      ]);
      expect(out.status).toBe(200);
      expect((await victim.ask('/api/v1/session')).statusCode).toBe(401);
      expect((await attacker.ask('/api/v1/session')).statusCode).toBe(200);
      // Longer than Node reads.
      const long = `${'a=b; '.repeat(10_000)}${attacker.cookie}`;
      expect((await raw(port, 'GET', '/api/v1/session', [long])).status).toBe(431);
    } finally {
      await listening.close();
    }
  });
});

describe('the library behind the port', () => {
  it.each([
    ...['/api/auth/sign-in/email', '/api/auth/get-session', '/api/auth/ok', '/api/auth'],
    ...['/api/v1/auth/sign-up/email', '/auth/sign-up/email'],
  ])('answers no path of its own: %s', async (url) => {
    const browser = await signedIn(ACME);
    for (const method of ['GET', 'POST'] as const) {
      const reply = await browser.ask(url, { method });
      expect(answerOf(reply)).toEqual({ status: 404, error: { code: 'NOT_FOUND' } });
    }
  });
});

describe('the audit of signing in and out', () => {
  const SUCCEEDED = { outcome: 'succeeded', reason_code: null };

  it('has every step, by person and network, and no address', async () => {
    const { email, user, ids } = await newcomer('acme_demo', 'borea_demo');
    const events = await eventsOf(async () => {
      const browser = new Browser(server, '198.51.100.77');
      await browser.signIn(email);
      await browser.choose(ids[0] ?? '');
      // Where they are already: nothing has changed.
      await browser.choose(ids[0] ?? '');
      await browser.choose(ids[1] ?? '');
      await browser.choose(newId());
      const cookie = browser.cookie;
      await browser.ask('/api/v1/session', { method: 'DELETE' });
      browser.cookie = cookie;
      await browser.ask('/api/v1/session', { method: 'DELETE' });
    });
    const network = '198.51.100.0/24';
    const of = (event_key: string, change = {}) => ({
      ...{ event_key, ...SUCCEEDED, user_id: user.id, network, ...change },
    });
    expect(events).toEqual([
      of('auth.sign_in'),
      of('auth.active_tenant_changed'),
      of('auth.active_tenant_changed'),
      of('auth.sign_out', { reason_code: 'by_user' }),
    ]);
  });

  it('says why somebody was refused, and names nobody', async () => {
    const disabled = await newcomer('acme_demo');
    await setUserStatus({ db: authDb, auth }, disabled.user.id, disabled.user.version, 'disabled');
    const from = '2001:db8:aa:bb::1';
    const events = await eventsOf(async () => {
      await new Browser(server, from).signIn(ACME, 'wrong');
      await new Browser(server, from).signIn('nobody@example.test', 'wrong');
      await new Browser(server, from).signIn(disabled.email);
    });
    const failed = (reason_code: string) => ({
      ...{ event_key: 'auth.sign_in', outcome: 'failed', reason_code, user_id: null },
      network: '2001:db8:aa::/48',
    });
    expect(events).toEqual([
      ...['bad_credentials', 'bad_credentials', 'user_disabled'].map(failed),
    ]);
  });

  it('has one event for all that a limit refuses, and one for the session that made room', async () => {
    const { email, user } = await newcomer('acme_demo');
    const events = await eventsOf(async () => {
      for (let i = 0; i < 11; i++) await new Browser().signIn(email);
      const guessing = new Browser();
      for (let i = 0; i < 15; i++) await guessing.signIn(ACME, 'wrong');
    });
    const count = (wanted: Partial<EventRow>) =>
      events.filter((event) =>
        Object.entries(wanted).every(([key, value]) => event[key as keyof EventRow] === value),
      ).length;
    expect(count({ event_key: 'auth.sign_in', outcome: 'succeeded', user_id: user.id })).toBe(11);
    expect(
      count({
        ...{ event_key: 'auth.session_revoked', reason_code: 'session_limit' },
        user_id: user.id,
      }),
    ).toBe(1);
    expect(count({ event_key: 'auth.sign_in', reason_code: 'bad_credentials' })).toBe(10);
    expect(count({ outcome: 'denied', reason_code: 'rate_limited', user_id: null })).toBe(1);
    expect(events).toHaveLength(23);
    // The tenant of the session that ended is gone with it.
    expect(await activeRows(email)).toHaveLength(10);
    expect(await sessionRows(email)).toHaveLength(10);
  });

  it('says that a session was ended only of one that was alive', async () => {
    const { email } = await newcomer('acme_demo');
    const refs: string[] = [];
    for (let i = 0; i < 10; i++) {
      await new Browser().signIn(email);
      const known = (await sessionRows(email)).map(({ id }) => id);
      refs.push(known.find((id) => !refs.includes(id)) ?? '');
    }
    const [idle, expired] = refs;
    await superuser.query(
      `UPDATE auth."session" SET "updatedAt" = now() - interval '13 hours' WHERE id = $1`,
      [idle],
    );
    await superuser.query(
      `UPDATE auth."session" SET "expiresAt" = now() - interval '1 second' WHERE id = $1`,
      [expired],
    );
    const keys = (events: EventRow[]) => events.map(({ event_key }) => event_key);
    const next = async () => keys(await eventsOf(() => new Browser().signIn(email)));
    // The two that were over go, with their tenants, and nobody was signed out by it.
    expect(await next()).toEqual(['auth.sign_in']);
    const kept = async () => [
      (await sessionRows(email)).map(({ id }) => id).sort(),
      (await activeRows(email)).map(({ session_ref }) => session_ref).sort(),
    ];
    const [sessions = [], tenants] = await kept();
    expect(sessions).toHaveLength(9);
    expect(tenants).toEqual(sessions);
    expect(sessions).not.toContain(idle);
    expect(sessions).not.toContain(expired);
    expect(await next()).toEqual(['auth.sign_in']);
    // Now ten are alive, and the oldest of them has to go.
    expect(await next()).toEqual(['auth.session_revoked', 'auth.sign_in']);
    expect((await kept())[0]).not.toContain(refs[2]);
  });

  /** Everything works but writing a platform event. */
  const withoutAudit = async <T>(work: () => Promise<T>): Promise<T> => {
    const columns = 'id, event_key, user_id, outcome, reason_code, request_id, client_ip_prefix';
    const table = 'app.platform_audit_event';
    await superuser.query(`REVOKE INSERT (${columns}) ON ${table} FROM app_auth`);
    try {
      return await work();
    } finally {
      await superuser.query(`GRANT INSERT (${columns}) ON ${table} TO app_auth`);
    }
  };
  const lostSince = (start: number) =>
    logs.slice(start).filter(({ event }) => event === 'audit-failed');

  it('that cannot be written: nobody is signed in, and nothing is held against them', async () => {
    const { email } = await newcomer('acme_demo');
    const browser = new Browser();
    // More often than a person may sign in: none of them counts.
    for (let i = 0; i < 25; i++) {
      const reply = await withoutAudit(() => browser.signIn(email));
      expect(answerOf(reply)).toEqual({ status: 503, error: { code: 'UNAVAILABLE' } });
      expect(reply.headers).not.toHaveProperty('set-cookie');
    }
    expect(await sessionRows(email)).toEqual([]);
    expect(await activeRows(email)).toEqual([]);
    expect((await browser.signIn(email)).statusCode).toBe(200);
  });

  it('that cannot be written, of the session that made room: nobody is signed in either', async () => {
    const { email } = await newcomer('acme_demo');
    for (let i = 0; i < 10; i++) await new Browser().signIn(email);
    const before = (await sessionRows(email)).map(({ id }) => id);
    const table = 'app.platform_audit_event';
    // Only this event: that of the sign-in itself could be written.
    await superuser.query(`ALTER TABLE ${table} ADD CONSTRAINT not_this
                             CHECK (event_key <> 'auth.session_revoked') NOT VALID`);
    try {
      const events = await eventsOf(async () => {
        const reply = await new Browser().signIn(email);
        expect(answerOf(reply)).toEqual({ status: 503, error: { code: 'UNAVAILABLE' } });
        expect(reply.headers).not.toHaveProperty('set-cookie');
      });
      expect(events).toEqual([]);
    } finally {
      await superuser.query(`ALTER TABLE ${table} DROP CONSTRAINT not_this`);
    }
    // The new one is gone. So is the oldest, which the README says.
    const after = (await sessionRows(email)).map(({ id }) => id);
    expect(after).toHaveLength(9);
    expect(before).toEqual(expect.arrayContaining(after));
  });

  it('that cannot be written: the tenant stays what it was', async () => {
    const { email, ids } = await newcomer('acme_demo', 'borea_demo');
    const browser = await signedIn(email);
    await browser.choose(ids[0] ?? '');
    const reply = await withoutAudit(() => browser.choose(ids[1] ?? ''));
    expect(reply.statusCode).toBe(503);
    expect(view(await browser.ask('/api/v1/session')).activeMembershipId).toBe(ids[0]);
  });

  it('that cannot be written: a refusal stays one, and so does signing out', async () => {
    const { email } = await newcomer('acme_demo');
    const browser = await signedIn(email);
    let start = logs.length;
    const refused = await withoutAudit(() => new Browser().signIn(email, 'wrong'));
    expect(answerOf(refused)).toEqual({ status: 401, error: { code: 'UNAUTHENTICATED' } });
    expect(lostSince(start)).toMatchObject([{ requestId: requestIdOf(refused), code: '42501' }]);

    start = logs.length;
    const cookie = browser.cookie;
    const out = await withoutAudit(() => browser.ask('/api/v1/session', { method: 'DELETE' }));
    expect(out.statusCode).toBe(200);
    expect(browser.cookie).toBe('');
    expect(lostSince(start)).toHaveLength(1);
    // The row does not wait for the event.
    expect(await activeRows(email)).toEqual([]);
    browser.cookie = cookie;
    expect((await browser.ask('/api/v1/session')).statusCode).toBe(401);
  });
});

describe('a database that does not answer', () => {
  const gone = Object.assign(new Error('canary'), { code: '08006' });
  /** All calls from the nth on fail. */
  const failingFrom = (nth: number): AuthDb => {
    let calls = 0;
    const run = <T>(work: () => Promise<T>): Promise<T> => {
      calls += 1;
      return calls >= nth ? Promise.reject(gone) : work();
    };
    return {
      withAuthTx: (fn) => run(() => authDb.withAuthTx(fn)),
      withUserTx: (id, fn) => run(() => authDb.withUserTx(id, fn)),
      ping: () => authDb.ping(),
      close: () => authDb.close(),
    };
  };
  const UNAVAILABLE = { status: 503, error: { code: 'UNAVAILABLE' } };

  it('is never "wrong password", at whichever step it stops', async () => {
    const { email } = await newcomer('acme_demo');
    for (let nth = 1; nth <= 10; nth++) {
      const broken = failingFrom(nth);
      const own = await createBetterAuthPort(broken, SETTINGS, { hashing });
      const reply = await new Browser(serve({ auth: own, authDb: broken })).signIn(email);
      expect(answerOf(reply), `from transaction ${String(nth)}`).toEqual(UNAVAILABLE);
      expect(reply.headers).not.toHaveProperty('set-cookie');
      expect(reply.body).not.toContain('canary');
    }
    // One more, and all of them were there.
    const whole = failingFrom(11);
    const own = await createBetterAuthPort(whole, SETTINGS, { hashing });
    const reply = await new Browser(serve({ auth: own, authDb: whole })).signIn(email);
    expect(reply.statusCode).toBe(200);
  });

  it('is never "signed out", and touches no cookie', async () => {
    const browser = await signedIn(ACME);
    for (const [parts, urls] of [
      [failingFrom(1), ['/api/v1/session', '/api/v1/tenant']],
      [failingFrom(4), ['/api/v1/session']],
      [failingFrom(5), ['/api/v1/tenant']],
    ] as const) {
      const own = await createBetterAuthPort(parts, SETTINGS, { hashing });
      for (const url of urls) {
        const elsewhere = new Browser(serve({ auth: own, authDb: parts }));
        elsewhere.cookie = browser.cookie;
        const reply = await elsewhere.ask(url);
        expect(answerOf(reply), url).toEqual(UNAVAILABLE);
        expect(reply.headers).not.toHaveProperty('set-cookie');
      }
    }
    const refusing: AuthPort = { ...auth, signOut: () => Promise.reject(gone) };
    const stuck = new Browser(serve({ auth: refusing }));
    stuck.cookie = browser.cookie;
    const reply = await stuck.ask('/api/v1/session', { method: 'DELETE' });
    expect(answerOf(reply)).toEqual(UNAVAILABLE);
    expect(reply.headers).not.toHaveProperty('set-cookie');
    expect((await browser.ask('/api/v1/session')).statusCode).toBe(200);
  });

  it('answers as one that has too many passwords to look at', async () => {
    const { email } = await newcomer('acme_demo');
    const gate = Promise.withResolvers<undefined>();
    const slow = {
      hash: hashing.hash,
      verify: async (input: Parameters<typeof hashing.verify>[0]) => {
        await gate.promise;
        return hashing.verify(input);
      },
    };
    const own = await createBetterAuthPort(authDb, SETTINGS, { hashing: slow });
    const busy = serve({ auth: own });
    const address = newAddress();
    const replies: Reply[] = [];
    const events = await eventsOf(async () => {
      const first = [1, 2].map(() => new Browser(busy, address).signIn(email));
      // Behind the two that are under way: at once.
      replies.push(await new Browser(busy, address).signIn(email));
      gate.resolve(undefined);
      replies.push(...(await Promise.all(first)));
    });
    const [third, ...rest] = replies;
    if (!third) throw new Error('no answer');
    expect(answerOf(third)).toEqual(UNAVAILABLE);
    expect(third.headers).not.toHaveProperty('set-cookie');
    expect(rest.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(events.map(({ event_key }) => event_key)).toEqual(['auth.sign_in', 'auth.sign_in']);
  });
});

describe('a sign-in that succeeds after its answer', () => {
  it('has no session, no tenant, and one line', async () => {
    const { email } = await newcomer('acme_demo');
    const gate = Promise.withResolvers<undefined>();
    const slow = {
      hash: hashing.hash,
      verify: async (input: Parameters<typeof hashing.verify>[0]) => {
        await gate.promise;
        return hashing.verify(input);
      },
    };
    const own = await createBetterAuthPort(authDb, SETTINGS, { hashing: slow });
    // The shortest time that a handler can have.
    const short = serve({ auth: own }, { transactionTimeoutMs: 1, handlerMarginMs: 10_001 });
    const reply = await new Browser(short).signIn(email);
    expect(answerOf(reply)).toEqual({ status: 503, error: { code: 'UNAVAILABLE' } });
    const about = () =>
      logs.filter(
        ({ event, ...entry }) =>
          event.startsWith('handler-') && entry['requestId'] === requestIdOf(reply),
      );
    const events = await eventsOf(async () => {
      gate.resolve(undefined);
      await vi.waitFor(() => {
        expect(about()).toHaveLength(1);
      });
    });
    expect(about()).toMatchObject([{ event: 'handler-finished-late', route: 'session.create' }]);
    // It did succeed, and nobody has its cookie.
    expect(events.map(({ event_key }) => event_key)).toEqual(['auth.sign_in']);
    expect(await sessionRows(email)).toEqual([]);
    expect(await activeRows(email)).toEqual([]);
  }, 60_000);
});

describe('the limits of a client', () => {
  it('are of the address behind the proxy, and of nothing a client writes', async () => {
    const direct = serve({}, { trustedProxies: [] });
    // Without a trusted proxy the header is the client's own word: one client, whatever it says.
    const replies = [];
    for (let i = 0; i < 11; i++) {
      const email = 'manager@acme-demo.example';
      replies.push(await new Browser(direct, `203.0.113.${String(i)}`).signIn(email, 'wrong'));
    }
    const start = logs.length;
    const events = await eventsOf(() => new Browser(direct, '203.0.113.99').signIn(ACME));
    expect(events).toEqual([]);
    expect(replies.every(({ statusCode }) => statusCode === 401)).toBe(true);
    // The right password, and refused: the pair of address and client has had its ten.
    const right = await new Browser(direct, '203.0.113.100').signIn(ACME);
    expect(right.statusCode).toBe(401);
    expect(logs.slice(start).some(({ event }) => event === 'audit-failed')).toBe(false);
    // The same person from a place that the proxy vouches for.
    expect((await new Browser().signIn(ACME)).statusCode).toBe(200);
  });

  it('refuse a session that asks too much, with one event, and let it sign out', async () => {
    const { email, user } = await newcomer('acme_demo');
    const strict = serve({}, { requestsPerMinute: 10, denialsPerMinute: 3 });
    const browser = await signedIn(email, strict);
    const codes: number[] = [];
    const events = await eventsOf(async () => {
      for (let i = 0; i < 8; i++) codes.push((await browser.ask('/api/v1/forbidden')).statusCode);
      for (let i = 0; i < 8; i++) codes.push((await browser.ask('/api/v1/session')).statusCode);
      codes.push((await browser.ask('/api/v1/session', { method: 'DELETE' })).statusCode);
    });
    expect(codes).toEqual([
      ...[403, 403, 403, 429, 429, 429, 429, 429],
      ...[200, 200, 429, 429, 429, 429, 429, 429, 200],
    ]);
    expect(events.map(({ event_key, user_id }) => [event_key, user_id])).toEqual([
      ['auth.requests_limited', user.id],
      ['auth.sign_out', user.id],
    ]);
    const { rows } = await superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.audit_event
       WHERE action_key = 'test.secret.write' AND actor_id = (
         SELECT id::text FROM app.membership WHERE user_id = $1)`,
      [user.id],
    );
    expect(rows).toEqual([{ n: 3 }]);
  });
});
