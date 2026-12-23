/** Better Auth behind the port: the contract, and what only this adapter can get wrong. */
import { recordPlatformAudit } from '@aibos/audit';
import { Secret } from '@aibos/config';
import { newId, TenantId, type UserId } from '@aibos/contracts';
import { NestedTenantTxError } from '@aibos/db';
import { issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { provisionTenant } from '@aibos/platform';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AuthBusyError,
  AuthConfigError,
  createMembership,
  listMembershipsForUser,
  provisionUser,
  resolveUser,
  setMembershipStatus,
  setUserStatus,
  type Accounts,
  type AuthSettings,
} from '../src/index.ts';
import { createBetterAuthPort } from '../src/better-auth/index.ts';
import { createLibrary } from '../src/better-auth/library.ts';
import type { Hashing } from '../src/password-hash.ts';
import { cookieHeader, describeAuthPort } from './support/auth-port-contract.ts';
import {
  openTestDatabase,
  QUICK_HASHING,
  randomEmail,
  randomPassword,
  testSettings,
  type TestDatabase,
} from './support/database.ts';

const HOUR = 60 * 60_000;
const settings = testSettings;
type Options = NonNullable<Parameters<typeof createBetterAuthPort>[2]>;
const openPort = (db: AuthDb, change: Partial<AuthSettings> = {}, options: Options = {}) =>
  createBetterAuthPort(db, settings(change), { hashing: QUICK_HASHING, ...options });

/** The first four of these to be done. */
function firstFour(calls: readonly Promise<unknown>[]): Promise<unknown[]> {
  const { promise, resolve } = Promise.withResolvers<unknown[]>();
  const done: unknown[] = [];
  for (const call of calls) {
    void call.then((result) => {
      if (done.push(result) === 4) resolve([...done]);
    });
  }
  return promise;
}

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
    accounts: { db, auth: await openPort(db) },
    foreign: { db, auth: await openPort(db) },
    ...{ later, idleTimeoutMs, absoluteTimeoutMs },
    close: () => database.close(),
  };
});

describe('Better Auth behind the port', () => {
  let database: TestDatabase;
  let accounts: Accounts;
  beforeAll(async () => {
    database = await openTestDatabase();
    accounts = { db: database.auth, auth: await openPort(database.auth) };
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
      const auth = await openPort(accounts.db, { origin, allowInsecureLoopback: true });
      const own = { ...accounts, auth };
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

  it('keeps the password in our own format, by the hashing it has unless told otherwise', async () => {
    const auth = await createBetterAuthPort(accounts.db, settings());
    const own = { ...accounts, auth };
    const { password, email } = await person(own);
    const { session } = await signedIn(email, password, own);
    const [account = {}] = await rowsOf('account', 'userId', session.subject);
    expect(account['password']).toMatch(/^\$scrypt\$v=1\$ln=17,r=8,p=1\$/);
    expect(await signIn(email, randomPassword(), own)).toEqual({ ok: false });
  });

  it('still knows a person without an active membership', async () => {
    const { user, email, password } = await person();
    const audit = {
      record: (entry: Parameters<typeof recordPlatformAudit>[1]) =>
        database.auth.withAuthTx((tx) => recordPlatformAudit(tx, entry)),
      lost: (error: unknown) => {
        throw error;
      },
    };
    const tenant = await provisionTenant(database.db, audit, {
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
      hash: (password) => (calls.push('hash'), QUICK_HASHING.hash(password)),
      verify: (input) => (calls.push('verify'), QUICK_HASHING.verify(input)),
    };
    const own = {
      ...accounts,
      auth: await openPort(accounts.db, {}, { hashing: counting }),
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
    const of = (max: number) => ({ max, windowMs: HOUR });
    const limits = { perPair: of(2), perEmail: of(3), perIp: of(4) };
    const own = {
      ...accounts,
      auth: await openPort(accounts.db, {}, { limits }),
    };
    const [victim, other] = [await person(own), await person(own)];
    const wrong = randomPassword();
    const from = (ip: string, { email }: { email: string }, password: Secret) =>
      signIn(email, password, own, ip);
    // Success costs nothing, however often.
    for (let i = 0; i < 6; i++)
      expect((await from('10.0.0.1', victim, victim.password)).ok).toBe(true);
    // Of one client for one address: the person themselves still gets in from elsewhere.
    for (let i = 0; i < 3; i++) await from('10.0.0.2', victim, wrong);
    expect(await from('10.0.0.2', victim, victim.password)).toStrictEqual({ ok: false });
    expect((await from('10.0.0.3', victim, victim.password)).ok).toBe(true);
    // Per address, from wherever.
    await from('10.0.0.3', victim, wrong);
    expect(await from('10.0.0.4', victim, victim.password)).toStrictEqual({ ok: false });
    expect((await from('10.0.0.4', other, other.password)).ok).toBe(true);
    // Per client, for whomever.
    for (let i = 0; i < 4; i++) await from('10.0.0.5', { email: randomEmail() }, wrong);
    expect(await from('10.0.0.5', other, other.password)).toStrictEqual({ ok: false });
    expect((await from('10.0.0.6', other, other.password)).ok).toBe(true);
    // Until the window is over.
    expect((await later(HOUR + 1, () => from('10.0.0.5', victim, victim.password))).ok).toBe(true);
  });

  it('does not free a locked address for passwords that are never looked at', async () => {
    const of = (max: number) => ({ max, windowMs: HOUR });
    const limits = { perPair: of(1), perEmail: of(1), perIp: of(1_000_000) };
    let hashed = 0;
    const hashing: Hashing = {
      hash: (password) => ((hashed += 1), QUICK_HASHING.hash(password)),
      verify: (input) => ((hashed += 1), QUICK_HASHING.verify(input)),
    };
    const own = { ...accounts, auth: await openPort(accounts.db, {}, { limits, hashing }) };
    const victim = await person(own);
    await signIn(victim.email, randomPassword(), own);
    expect(await signIn(victim.email, victim.password, own)).toEqual({ ok: false });
    hashed = 0;
    const long = 'x'.repeat(129);
    for (let i = 0; i <= 100_000; i++) {
      const email = `${String(i)}@example.test`;
      await own.auth.signIn({ email, password: long, clientIp: '10.0.0.1' });
    }
    expect(hashed).toBe(0);
    expect(await signIn(victim.email, victim.password, own)).toEqual({ ok: false });
    // Nor did they lock anybody out themselves.
    const other = await person(own);
    await own.auth.signIn({ email: other.email, password: long, clientIp: '10.0.0.1' });
    expect((await signIn(other.email, other.password, own)).ok).toBe(true);
  });

  /** One failure would lock the person out. */
  const STRICT = { max: 1, windowMs: HOUR };
  const strict = { perPair: STRICT, perEmail: STRICT, perIp: STRICT };

  it('makes seven transactions for a sign-in, and an outage in any of them is held against nobody', async () => {
    const { email, password } = await person();
    const { session } = await signedIn(email, password);
    await accounts.auth.revokeAllSessions(session.subject);
    const failure = Object.assign(new Error('gone'), { code: '08006' });
    /** The transaction that fails next, and how; none after it. */
    let nth = 0;
    let when: 'before' | 'after' = 'before';
    let calls = 0;
    const faulty: AuthDb = {
      ...accounts.db,
      withAuthTx: async (fn) => {
        calls += 1;
        const fails = calls === nth;
        if (fails && when === 'before') throw failure;
        const result = await accounts.db.withAuthTx(fn);
        if (fails) throw failure;
        return result;
      },
    };
    const own = { db: accounts.db, auth: await openPort(faulty, {}, { limits: strict }) };
    expect((await signIn(email, password, own)).ok).toBe(true);
    expect(calls).toBe(7);
    await accounts.auth.revokeAllSessions(session.subject);

    for (when of ['before', 'after'] as const) {
      for (nth = 1; nth <= 7; nth++) {
        calls = 0;
        const step = `${when} the end of transaction ${String(nth)}`;
        await expect(signIn(email, password, own), step).rejects.toBe(failure);
        // Nobody has its cookie, so nobody may have the session.
        expect(await rowsOf('session', 'userId', session.subject), step).toEqual([]);
      }
    }
    // Fourteen outages, and the limit is one failure.
    calls = 0;
    nth = 0;
    expect((await signIn(email, password, own)).ok).toBe(true);
    // While a wrong password does count.
    await signIn(email, randomPassword(), own);
    expect(await signIn(email, password, own)).toEqual({ ok: false });
  });

  it('says that it is busy with too many at once, and holds that against nobody', async () => {
    let [running, peak] = [0, 0];
    let gate = Promise.withResolvers<undefined>();
    const slow = async <T>(work: () => Promise<T>): Promise<T> => {
      running += 1;
      peak = Math.max(peak, running);
      await gate.promise;
      running -= 1;
      return work();
    };
    const hashing: Hashing = {
      hash: (password) => slow(() => QUICK_HASHING.hash(password)),
      verify: (input) => slow(() => QUICK_HASHING.verify(input)),
    };
    const { email, password } = await person();
    const six = { max: 6, windowMs: HOUR };
    const limits = { perPair: six, perEmail: six, perIp: six };
    const auth = await openPort(
      accounts.db,
      { maxParallelHashes: 2, hashWaitMs: 100 },
      { limits, hashing },
    );
    const own = { ...accounts, auth };
    const calls = Array.from({ length: 6 }, () => signIn(email, password, own));
    const results = calls.map((call) => call.catch((error: unknown) => error));
    // Two hold the slots until the others have given up.
    const busy = await firstFour(results);
    for (const error of busy) expect(error).toBeInstanceOf(AuthBusyError);
    // An address that nobody has, one that is none, and a new credential: the same answer.
    for (const wrong of [randomEmail(), '\u212Aemal@example.test']) {
      await expect(signIn(wrong, password, own)).rejects.toBeInstanceOf(AuthBusyError);
    }
    const credential = auth.createCredential({ email: randomEmail(), password });
    await expect(credential).rejects.toBeInstanceOf(AuthBusyError);
    gate.resolve(undefined);
    const all = await Promise.all(results);
    expect(all.filter((result) => (result as { ok?: boolean }).ok)).toHaveLength(2);
    expect(peak).toBe(2);
    // Six failures are allowed, and there have been none: six at once pass, given time.
    gate = Promise.withResolvers();
    gate.resolve(undefined);
    const again = Array.from({ length: 6 }, () => signIn(email, password, own));
    expect(
      (await Promise.allSettled(again)).filter((r) => r.status === 'fulfilled' && r.value.ok),
    ).toHaveLength(6);
    expect(peak).toBe(2);
  });

  it('never hashes inside a transaction, which would hold a connection for as long', async () => {
    const outside = () => accounts.db.withAuthTx(() => Promise.resolve());
    const hashing: Hashing = {
      // Refused with NestedTenantTxError inside another one.
      hash: async (password) => (await outside(), QUICK_HASHING.hash(password)),
      verify: async (input) => (await outside(), QUICK_HASHING.verify(input)),
    };
    const own = { ...accounts, auth: await openPort(accounts.db, {}, { hashing }) };
    const { email, password } = await person(own);
    expect((await signIn(email, password, own)).ok).toBe(true);
    expect(await signIn(randomEmail(), password, own)).toEqual({ ok: false });
    // That it would be noticed:
    const inside = accounts.db.withAuthTx(() => hashing.hash('x'));
    await expect(inside).rejects.toBeInstanceOf(NestedTenantTxError);
  });

  it('has no way to sign up, and hands out nothing of the library', async () => {
    expect(Object.keys(accounts.auth).sort()).toEqual([
      ...['createCredential', 'deleteCredential', 'revokeAllSessions'],
      ...['signIn', 'signOut', 'verifySession'],
    ]);
    // Even called directly, as nothing outside the adapter can, the library refuses.
    const library = createLibrary({
      ...{ db: accounts.db, secret: randomBytes(32).toString('hex'), hashing: QUICK_HASHING },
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
    const auth = await openPort({
      ...accounts.db,
      withAuthTx: () => Promise.reject(failure),
    });
    const input = { email, password: password.reveal(), clientIp: '10.0.0.1' };
    // More often than anybody may fail: an outage is not held against them.
    for (let i = 0; i < 11; i++) await expect(auth.signIn(input)).rejects.toBe(failure);
    await expect(auth.revokeAllSessions('x')).rejects.toBe(failure);
    // Signed with the same secret, so that the database is asked at all.
    const same = settings();
    const working = await openPort(accounts.db, same);
    const broken = await openPort(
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
    ['a filler for a secret', { secret: new Secret('a'.repeat(32)) }],
    ['a secret that is mostly blank', { secret: new Secret(`${' '.repeat(31)}a`) }],
    ['a secret of seven different characters', { secret: new Secret('abcdefg'.repeat(9)) }],
    ['no hashing at all', { maxParallelHashes: 0 }],
    ['an endless wait', { hashWaitMs: Infinity }],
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
