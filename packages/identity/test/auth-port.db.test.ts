/** Better Auth behind the port: the contract, and what only this adapter can get wrong. */
import { Secret } from '@aibos/config';
import { newId, TenantId, type UserId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { provisionTenant } from '@aibos/platform';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createMembership,
  listMembershipsForUser,
  provisionUser,
  resolveUser,
  setMembershipStatus,
  setUserStatus,
  type Accounts,
  type AuthSettings,
} from '../src/index.ts';
import { AuthConfigError, createBetterAuthPort } from '../src/better-auth/index.ts';
import { createLibrary, LIBRARY_HASHING, type Hashing } from '../src/better-auth/library.ts';
import { cookieHeader, describeAuthPort } from './support/auth-port-contract.ts';
import {
  openTestDatabase,
  randomEmail,
  randomPassword,
  type TestDatabase,
} from './support/database.ts';

const HOUR = 60 * 60_000;
const settings = (change: Partial<AuthSettings> = {}): AuthSettings => ({
  secret: new Secret(randomBytes(32).toString('hex')),
  origin: 'https://app.example.test',
  allowInsecureLoopback: false,
  idleTimeoutMs: 12 * HOUR,
  absoluteTimeoutMs: 7 * 24 * HOUR,
  ...change,
});

/** Only the clock: the gate's own timers go on. */
async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

describeAuthPort('Better Auth', async () => {
  const database = await openTestDatabase();
  const db = database.auth;
  const { idleTimeoutMs, absoluteTimeoutMs } = settings();
  return {
    accounts: { db, auth: await createBetterAuthPort(db, settings()) },
    foreign: { db, auth: await createBetterAuthPort(db, settings()) },
    ...{ later, idleTimeoutMs, absoluteTimeoutMs },
    close: () => database.close(),
  };
});

describe('Better Auth behind the port', () => {
  let database: TestDatabase;
  let accounts: Accounts;
  beforeAll(async () => {
    database = await openTestDatabase();
    accounts = { db: database.auth, auth: await createBetterAuthPort(database.auth, settings()) };
  });
  afterAll(async () => {
    await database.close();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const person = async (own = accounts) => {
    const [email, password] = [randomEmail(), randomPassword()];
    const user = await provisionUser(own, { email, displayName: 'Someone', password });
    return { user, email, password };
  };
  const signIn = (email: string, password: Secret, own = accounts, clientIp = '10.0.0.1') =>
    own.auth.signIn({ email, password: password.reveal(), clientIp });
  const signedIn = async (email: string, password: Secret, own = accounts) => {
    const result = await signIn(email, password, own);
    if (!result.ok) throw new Error('sign-in failed');
    return { ...result, cookie: cookieHeader(result.setCookies) };
  };
  const rowsOf = async (table: string, column: string, value: string) =>
    (
      await database.superuser.query<Record<string, unknown>>(
        `SELECT * FROM auth."${table}" WHERE "${column}" = $1`,
        [value],
      )
    ).rows;

  it('sets one cookie, for this host alone', async () => {
    const { email, password } = await person();
    const { setCookies } = await signedIn(email, password);
    expect(setCookies).toHaveLength(1);
    const [pair = '', ...attributes] = (setCookies[0] ?? '').split('; ');
    expect(pair).toMatch(/^__Host-session=/);
    expect(attributes.sort()).toEqual([
      'HttpOnly',
      `Max-Age=${String((7 * 24 * HOUR) / 1000)}`,
      'Path=/',
      'SameSite=Lax',
      'Secure',
    ]);
    const { clearCookies } = await accounts.auth.signOut(undefined);
    for (const cookie of clearCookies) {
      expect(cookie).toMatch(/; Path=\/; HttpOnly; Secure; SameSite=Lax/);
      expect(cookie).not.toMatch(/domain/i);
    }
    expect(clearCookies.some((cookie) => cookie.startsWith('__Host-session=;'))).toBe(true);
  });

  it('is not Secure on a loopback origin that was allowed, and works the same', async () => {
    for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
      const loopback = settings({ origin, allowInsecureLoopback: true });
      const own = { ...accounts, auth: await createBetterAuthPort(accounts.db, loopback) };
      const { email, password } = await person(own);
      const { setCookies, cookie, session } = await signedIn(email, password, own);
      expect(setCookies[0]).toMatch(
        /^session=[^;]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Lax$/,
      );
      expect(await own.auth.verifySession(cookie)).toEqual(session);
    }
  });

  it('keeps no role, tenant or organization with a session or in the cookie', async () => {
    const { user, email, password } = await person();
    const { cookie, session } = await signedIn(email, password);
    const [row = {}, ...more] = await rowsOf('session', 'userId', session.subject);
    expect(more).toEqual([]);
    expect(Object.keys(row).sort()).toEqual([
      ...['createdAt', 'expiresAt', 'id', 'ipAddress', 'token', 'updatedAt', 'userAgent', 'userId'],
    ]);
    // Neither where from nor with what: the columns are the library's, and stay empty.
    expect(row).toMatchObject({ id: session.sessionRef, ipAddress: '', userAgent: '' });
    // The cookie is the token of that row and a signature, nothing else.
    const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
    const [token, signature, ...rest] = value.split('.');
    expect(token).toBe(row['token']);
    expect(Buffer.from(signature ?? '', 'base64')).toHaveLength(32);
    expect(rest).toEqual([]);
    // Nor who the person is with us, or anything secret on our side.
    expect(JSON.stringify(row)).not.toContain(user.id);
    const { rows } = await database.superuser.query('SELECT * FROM app.app_user WHERE id = $1', [
      user.id,
    ]);
    const [account = {}] = await rowsOf('account', 'userId', session.subject);
    for (const secret of [row['token'], account['password'], password.reveal()]) {
      expect(JSON.stringify(rows)).not.toContain(secret);
    }
  });

  it('keeps the password as the library hashes it', async () => {
    const { password, email } = await person();
    const { session } = await signedIn(email, password);
    const [account = {}] = await rowsOf('account', 'userId', session.subject);
    expect(account['password']).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(
      await LIBRARY_HASHING.verify({
        hash: String(account['password']),
        password: password.reveal(),
      }),
    ).toBe(true);
  });

  it('still knows a person without an active membership', async () => {
    const { user, email, password } = await person();
    const tenant = await provisionTenant(database.db, {
      ...{ slug: `t-${newId()}`, name: 'A', locale: 'en', baseCurrency: 'EUR' },
    });
    const context = issueTenantContext(database.db, {
      tenantId: TenantId.parse(tenant.id),
      actor: { type: 'system', name: 'test' },
      requestId: newId(),
    });
    const { cookie } = await signedIn(email, password);
    const seen = async (): Promise<[UserId | null, number]> => {
      const session = await accounts.auth.verifySession(cookie);
      return [
        session && (await resolveUser(accounts.db, session)),
        (await listMembershipsForUser(accounts.db, user.id)).length,
      ];
    };
    const { id } = await database.db.withTenantTx(context, (tx) =>
      createMembership(tx, { tenantId: tenant.id, userId: user.id }),
    );
    expect(await seen()).toEqual([user.id, 1]);
    await database.db.withTenantTx(context, (tx) => setMembershipStatus(tx, id, 1, 'inactive'));
    expect(await seen()).toEqual([user.id, 0]);
  });

  it('refuses a disabled person whose sessions could not be ended', async () => {
    const { user, email, password } = await person();
    const { cookie, session } = await signedIn(email, password);
    const failure = new Error('no answer');
    const failing: Accounts = {
      ...accounts,
      auth: { ...accounts.auth, revokeAllSessions: () => Promise.reject(failure) },
    };
    await expect(setUserStatus(failing, user.id, 1, 'disabled')).rejects.toBe(failure);
    expect(await rowsOf('session', 'userId', session.subject)).toHaveLength(1);
    expect(await accounts.auth.verifySession(cookie)).toBeNull();
    // Not let in again before the sessions are gone: the old one would live again.
    await expect(setUserStatus(failing, user.id, 2, 'active')).rejects.toBe(failure);
    expect(await accounts.auth.verifySession(cookie)).toBeNull();
    await setUserStatus(accounts, user.id, 2, 'active');
    expect(await rowsOf('session', 'userId', session.subject)).toEqual([]);
    expect(await accounts.auth.verifySession(cookie)).toBeNull();
  });

  it('makes no session for a disabled person, not even one that it takes back', async () => {
    const { user, email, password } = await person();
    const { session } = await signedIn(email, password);
    await setUserStatus(accounts, user.id, 1, 'disabled');
    expect(await signIn(email, password)).toEqual({ ok: false });
    expect(await rowsOf('session', 'userId', session.subject)).toEqual([]);
  });

  it('hashes once, whether the address is known or not', async () => {
    const calls: string[] = [];
    const counting: Hashing = {
      hash: (password) => (calls.push('hash'), LIBRARY_HASHING.hash(password)),
      verify: (input) => (calls.push('verify'), LIBRARY_HASHING.verify(input)),
    };
    const own = {
      ...accounts,
      auth: await createBetterAuthPort(accounts.db, settings(), { hashing: counting }),
    };
    const [known, disabled] = [await person(own), await person(own)];
    await setUserStatus(own, disabled.user.id, 1, 'disabled');
    const counted = async (email: string, password: Secret) => {
      calls.length = 0;
      expect(await signIn(email, password, own)).toEqual({ ok: false });
      return calls.length;
    };
    expect(await counted(randomEmail(), randomPassword())).toBe(1);
    expect(await counted(known.email, randomPassword())).toBe(1);
    expect(await counted(disabled.email, disabled.password)).toBe(1);
    expect(await counted('\u212Aemal@example.test', randomPassword())).toBe(1);
    // Its length is told by the caller, not by the address: no work for either.
    const long = new Secret('x'.repeat(129));
    expect([await counted(known.email, long), await counted(randomEmail(), long)]).toEqual([0, 0]);
  });

  it('refuses after too many failures, without looking at the password', async () => {
    const limits = { perIp: { max: 4, windowMs: HOUR }, perEmail: { max: 2, windowMs: HOUR } };
    const own = {
      ...accounts,
      auth: await createBetterAuthPort(accounts.db, settings(), { limits }),
    };
    const [victim, other] = [await person(own), await person(own)];
    const wrong = randomPassword();
    const from = (ip: string, { email }: { email: string }, password: Secret) =>
      signIn(email, password, own, ip);
    // Success costs nothing, however often.
    for (let i = 0; i < 6; i++)
      expect((await from('10.0.0.1', victim, victim.password)).ok).toBe(true);
    // Per address, from wherever.
    for (const ip of ['10.0.0.2', '10.0.0.3']) await from(ip, victim, wrong);
    expect(await from('10.0.0.4', victim, victim.password)).toStrictEqual({ ok: false });
    expect((await from('10.0.0.4', other, other.password)).ok).toBe(true);
    // Per client, for whomever.
    for (let i = 0; i < 4; i++) await from('10.0.0.5', { email: randomEmail() }, wrong);
    expect(await from('10.0.0.5', other, other.password)).toStrictEqual({ ok: false });
    expect((await from('10.0.0.6', other, other.password)).ok).toBe(true);
    // Until the window is over.
    expect((await later(HOUR + 1, () => from('10.0.0.5', victim, victim.password))).ok).toBe(true);
  });

  it('has no way to sign up, and hands out nothing of the library', async () => {
    expect(Object.keys(accounts.auth).sort()).toEqual([
      ...['createCredential', 'deleteCredential', 'revokeAllSessions'],
      ...['signIn', 'signOut', 'verifySession'],
    ]);
    // Even called directly, as nothing outside the adapter can, the library refuses.
    const library = createLibrary({
      ...{ db: accounts.db, secret: randomBytes(32).toString('hex'), hashing: LIBRARY_HASHING },
      ...{ origin: 'https://app.example.test', secureCookies: true, absoluteSeconds: 60 },
      mayOpenSession: () => Promise.resolve(true),
    });
    const email = randomEmail();
    const body = { email, password: randomPassword().reveal(), name: 'Someone' };
    await expect(library.api.signUpEmail({ body })).rejects.toMatchObject({ statusCode: 400 });
    expect(await rowsOf('user', 'email', email)).toEqual([]);
  });

  it('says so when the database does not answer, and does not call it a wrong password', async () => {
    const { email, password } = await person();
    const { cookie } = await signedIn(email, password);
    const failure = Object.assign(new Error('gone'), { code: '08006' });
    const auth = await createBetterAuthPort(
      { ...accounts.db, withAuthTx: () => Promise.reject(failure) },
      settings(),
    );
    const input = { email, password: password.reveal(), clientIp: '10.0.0.1' };
    // More often than anybody may fail: an outage is not held against them.
    for (let i = 0; i < 11; i++) await expect(auth.signIn(input)).rejects.toBe(failure);
    await expect(auth.revokeAllSessions('x')).rejects.toBe(failure);
    // Signed with the same secret, so that the database is asked at all.
    const same = settings();
    const working = await createBetterAuthPort(accounts.db, same);
    const broken = await createBetterAuthPort(
      { ...accounts.db, withAuthTx: () => Promise.reject(failure) },
      same,
    );
    const result = await working.signIn(input);
    const own = result.ok ? cookieHeader(result.setCookies) : cookie;
    await expect(broken.verifySession(own)).rejects.toBe(failure);
    // The cookie is not cleared as if the session had ended.
    await expect(broken.signOut(own)).rejects.toBe(failure);
    expect(await working.verifySession(own)).not.toBeNull();
  });

  it('writes no token, hash or password to a log or into an error', async () => {
    const written: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(
        (...parts) => void written.push(parts.join(' ')),
      );
    }
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((text) => {
        written.push(String(text));
        return true;
      });
    }
    const { email, password } = await person();
    const { session, cookie } = await signedIn(email, password);
    await signIn(email, randomPassword());
    await signIn(randomEmail(), password);
    await accounts.auth.verifySession(cookie.slice(0, -4));
    const [row = {}] = await rowsOf('session', 'userId', session.subject);
    const [account = {}] = await rowsOf('account', 'userId', session.subject);
    vi.restoreAllMocks();
    expect(written).toEqual([]);

    // What PostgreSQL says of a row it refuses would quote it, were it not for row-level security.
    const token = String(row['token']);
    const hash = String(account['password']);
    const client = await database.scratch.connect('app_auth');
    try {
      const refused = [
        client.query(
          `INSERT INTO auth."session" ("id", "expiresAt", "token", "updatedAt", "userId")
           VALUES ('x', now(), $1, now(), $2)`,
          [token, session.subject],
        ),
        client.query(
          `INSERT INTO auth."account" ("id", "accountId", "providerId", "userId", "password")
           VALUES ('x', 'x', 'x', $1, $2)`,
          [session.subject, hash],
        ),
      ];
      for (const [index, code] of ['23505', '23502'].entries()) {
        const error: unknown = await refused[index]?.catch((e: unknown) => e);
        expect(error).toMatchObject({ code });
        const all = JSON.stringify(error, Object.getOwnPropertyNames(error));
        for (const secret of [token, hash]) expect(all).not.toContain(secret);
      }
    } finally {
      await client.end();
    }
  });

  it.each([
    ['BETTER_AUTH_TELEMETRY', '1'],
    ['BETTER_AUTH_SECRETS', '1:x'],
    ['BETTER_AUTH_SECRET', ''],
  ])('does not start with %s, which the library would follow instead', async (name, value) => {
    vi.stubEnv(name, value);
    const start = createBetterAuthPort(accounts.db, settings());
    await expect(start).rejects.toThrow(
      new AuthConfigError(`Must not be set in the environment: ${name}`),
    );
  });

  it.each<[string, Partial<AuthSettings>]>([
    ['a short secret', { secret: new Secret(randomBytes(15).toString('hex')) }],
    ['plain http', { origin: 'http://app.example.test' }],
    [
      'plain http that is allowed on loopback only',
      { origin: 'http://app.example.test', allowInsecureLoopback: true },
    ],
    ['a loopback that was not allowed', { origin: 'http://localhost:3000' }],
    [
      'a name that only begins like loopback',
      { origin: 'http://localhost.example.test', allowInsecureLoopback: true },
    ],
    ['a path', { origin: 'https://app.example.test/' }],
    ['no origin', { origin: '' }],
    ['an idle limit above the absolute one', { idleTimeoutMs: 2 * HOUR, absoluteTimeoutMs: HOUR }],
    ['no idle limit', { idleTimeoutMs: 0 }],
    ['an endless session', { absoluteTimeoutMs: Infinity }],
  ])('does not start with %s', async (_, change) => {
    const wrong = settings(change);
    const error: unknown = await createBetterAuthPort(accounts.db, wrong).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthConfigError);
    expect(String(error)).not.toContain(wrong.secret.reveal());
  });
});
