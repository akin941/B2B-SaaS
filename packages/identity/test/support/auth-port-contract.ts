/**
 * What every `AuthPort` must do, whatever is behind it: a second adapter runs this same file.
 * It knows no cookie name, table or library.
 */
import { Secret } from '@aibos/config';
import { UserId } from '@aibos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  finishUser,
  provisionUser,
  resolveUser,
  setUserStatus,
  type Accounts,
  type SignInResult,
  type User,
} from '../../src/index.ts';
import { randomEmail, randomPassword } from './database.ts';

export interface AuthPortHarness {
  readonly accounts: Accounts;
  /** Runs `fn` as if this much time had passed. */
  later<T>(ms: number, fn: () => Promise<T>): Promise<T>;
  readonly idleTimeoutMs: number;
  readonly absoluteTimeoutMs: number;
  /** A port of the same database that signs with another secret. */
  readonly foreign: Accounts;
  close(): Promise<void>;
}

/** What a browser sends back for the cookies it was given. */
export const cookieHeader = (setCookies: readonly string[]) =>
  setCookies.map((cookie) => cookie.split(';')[0]).join('; ');

type Success = Extract<SignInResult, { ok: true }>;

export function describeAuthPort(name: string, open: () => Promise<AuthPortHarness>): void {
  describe(`the auth port: ${name}`, () => {
    let harness: AuthPortHarness;
    let nextIp = 0;
    beforeAll(async () => {
      harness = await open();
    });
    afterAll(async () => {
      await harness.close();
    });

    /** Every caller comes from a place of its own, so that no limit joins two tests. */
    const clientIp = () => `10.1.${String(nextIp >> 8)}.${String(nextIp++ & 255)}`;
    const attempt = (email: string, password: Secret | string, accounts = harness.accounts) =>
      accounts.auth.signIn({
        email,
        password: typeof password === 'string' ? password : password.reveal(),
        clientIp: clientIp(),
      });
    const person = async () => {
      const [email, password] = [randomEmail(), randomPassword()];
      const user = await provisionUser(harness.accounts, { email, displayName: 'P', password });
      return { user, email, password };
    };
    const signedIn = async (email: string, password: Secret) => {
      const result = await attempt(email, password);
      if (!result.ok) throw new Error('sign-in failed');
      return { ...result, cookie: cookieHeader(result.setCookies) };
    };
    const verify = (cookie: string | undefined) => harness.accounts.auth.verifySession(cookie);
    const set = (user: User, version: number, status: 'active' | 'disabled') =>
      setUserStatus(harness.accounts, user.id, version, status);

    it('says which person it is after a sign-in, and nothing about them', async () => {
      const { user, email, password } = await person();
      const { cookie, session } = await signedIn(` ${email.toUpperCase()} `, password);
      expect(await verify(cookie)).toEqual(session);
      expect(Object.keys(session).sort()).toEqual(['expiresAt', 'issuer', 'sessionRef', 'subject']);
      expect(await resolveUser(harness.accounts.db, session)).toBe(user.id);
    });

    it('names a session without giving its cookie away', async () => {
      const { email, password } = await person();
      const one = await signedIn(email, password);
      const other = await signedIn(email, password);
      expect(one.session.sessionRef).not.toBe(other.session.sessionRef);
      expect((await verify(one.cookie))?.sessionRef).toBe(one.session.sessionRef);
      expect(decodeURIComponent(one.cookie)).not.toContain(one.session.sessionRef);
      const value = one.cookie.slice(one.cookie.indexOf('=') + 1);
      expect(await verify(one.cookie.replace(value, one.session.sessionRef))).toBeNull();
    });

    it('accepts no other cookie', async () => {
      const { email, password } = await person();
      const { cookie } = await signedIn(email, password);
      const at = cookie.indexOf('=') + 1;
      const [cookieName, value] = [cookie.slice(0, at), cookie.slice(at)];
      const swapped = (index: number) =>
        cookieName +
        value.slice(0, index) +
        (value[index] === 'A' ? 'B' : 'A') +
        value.slice(index + 1);
      const refused = [
        undefined,
        '',
        'x',
        'a=b',
        cookieName,
        `${cookieName}undefined`,
        swapped(0),
        swapped(value.length - 10),
        cookie.slice(0, -5),
        cookieName + value.slice(0, value.length / 2),
        `other-${cookie}`,
        `${cookie}\r\nx: y`,
        '\u0000',
        'ş=ı',
      ];
      for (const wrong of refused) expect(await verify(wrong), JSON.stringify(wrong)).toBeNull();
      // The very cookie still works: what was refused was refused for what was changed.
      expect(await verify(`a=b; ${cookie}; c=d`)).not.toBeNull();
      // Signed with another secret, for a session that is there.
      const foreign = (await attempt(email, password, harness.foreign)) as Success;
      expect(foreign.ok).toBe(true);
      expect(await verify(cookieHeader(foreign.setCookies))).toBeNull();
    });

    it('ends a session that is not used, and one that is used, in the end', async () => {
      const { email, password } = await person();
      const { idleTimeoutMs: idle, absoluteTimeoutMs: absolute } = harness;
      const later = <T>(ms: number, fn: () => Promise<T>) => harness.later(ms, fn);
      const { cookie, session } = await signedIn(email, password);
      expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(absolute - 60_000);
      expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(absolute);
      // Used often enough it lives beyond the idle limit, with the same end.
      let now = 0;
      for (; now + idle * 0.9 < absolute; now += idle * 0.9) {
        expect(await later(now, () => verify(cookie))).toEqual(session);
      }
      expect(await later(absolute + 1000, () => verify(cookie))).toBeNull();

      const [unused, just] = [await signedIn(email, password), await signedIn(email, password)];
      expect(await later(idle * 0.9, () => verify(just.cookie))).toEqual(just.session);
      expect(await later(idle + 1000, () => verify(unused.cookie))).toBeNull();
      // For good, also for a clock that is set back.
      expect(await verify(unused.cookie)).toBeNull();
    });

    it('signs one session out at once', async () => {
      const { email, password } = await person();
      const [one, other] = [await signedIn(email, password), await signedIn(email, password)];
      const { clearCookies, ended } = await harness.accounts.auth.signOut(one.cookie);
      expect(ended).toBe(true);
      expect(clearCookies.length).toBeGreaterThan(0);
      for (const cookie of clearCookies) expect(cookie).toMatch(/^[^=]+=;.*Max-Age=0/i);
      expect(await verify(one.cookie)).toBeNull();
      expect(await verify(other.cookie)).toEqual(other.session);
      // Again, or without a session: the same cookies to clear, and nothing that ended.
      for (const cookie of [one.cookie, undefined, 'a=b']) {
        expect(await harness.accounts.auth.signOut(cookie)).toEqual({ clearCookies, ended: false });
      }
    });

    it('says of one of several sign-outs at once that it ended the session', async () => {
      const { email, password } = await person();
      const { cookie } = await signedIn(email, password);
      const all = await Promise.all(
        Array.from({ length: 5 }, () => harness.accounts.auth.signOut(cookie)),
      );
      expect(all.filter(({ ended }) => ended)).toHaveLength(1);
    });

    it('takes a sign-in back that nobody will get the cookie of', async () => {
      const { email, password } = await person();
      const [kept, dropped] = [await signedIn(email, password), await signedIn(email, password)];
      await dropped.takeBack();
      await dropped.takeBack();
      expect(await verify(dropped.cookie)).toBeNull();
      expect(await verify(kept.cookie)).toEqual(kept.session);
    });

    it('keeps ten sessions of a person, and ends the oldest for a new one', async () => {
      const { email, password } = await person();
      const other = await person();
      const bystander = await signedIn(other.email, other.password);
      const all: Awaited<ReturnType<typeof signedIn>>[] = [];
      for (let i = 0; i < 12; i++) all.push(await signedIn(email, password));
      expect(all.slice(0, 10).flatMap(({ endedSessions }) => endedSessions)).toEqual([]);
      // Which ones, by name, so that what is kept beside a session can go with it.
      expect(all.slice(10).map(({ endedSessions }) => endedSessions)).toEqual(
        all.slice(0, 2).map(({ session }) => [session.sessionRef]),
      );
      const living = await Promise.all(all.map(({ cookie }) => verify(cookie)));
      expect(living.map((session) => session !== null)).toEqual([
        ...[false, false],
        ...Array<boolean>(10).fill(true),
      ]);
      expect(await verify(bystander.cookie)).toEqual(bystander.session);
    });

    it('revokes all sessions of one person at once', async () => {
      const [a, b] = [await person(), await person()];
      const sessions = [await signedIn(a.email, a.password), await signedIn(a.email, a.password)];
      const other = await signedIn(b.email, b.password);
      await harness.accounts.auth.revokeAllSessions(sessions[0]?.session.subject ?? '');
      for (const { cookie } of sessions) expect(await verify(cookie)).toBeNull();
      expect(await verify(other.cookie)).toEqual(other.session);
      expect((await attempt(a.email, a.password)).ok).toBe(true);
    });

    it('knows a disabled person no more, and again when they are enabled', async () => {
      const { user, email, password } = await person();
      const { cookie, session } = await signedIn(email, password);
      await set(user, 1, 'disabled');
      expect(await verify(cookie)).toBeNull();
      expect(await resolveUser(harness.accounts.db, session)).toBeNull();
      expect(await attempt(email, password)).toEqual({ ok: false });
      await set(user, 2, 'active');
      expect(await verify(cookie)).toBeNull();
      expect((await attempt(email, password)).ok).toBe(true);
    });

    it('gives the same refusal for every reason', async () => {
      const [known, disabled] = [await person(), await person()];
      await set(disabled.user, 1, 'disabled');
      const refusals = [
        attempt(randomEmail(), known.password),
        attempt(known.email, randomPassword()),
        attempt(disabled.email, disabled.password),
        attempt(known.email.replace(/^./, '\u212A'), known.password),
        attempt('no address', known.password),
        attempt('', ''),
        attempt(known.email, ''),
        attempt(known.email, 'x'.repeat(100_000)),
      ];
      for (const refusal of await Promise.all(refusals)) {
        expect(refusal).toStrictEqual({ ok: false });
        expect(Reflect.ownKeys(refusal)).toEqual(['ok']);
      }
      expect((await attempt(known.email, known.password)).ok).toBe(true);
    });

    it('refuses what is no address, password or client the same way, without a throw', async () => {
      const { email, password } = await person();
      const good = { email, password: password.reveal(), clientIp: clientIp() };
      const signIn = (input: unknown) => harness.accounts.auth.signIn(input as typeof good);
      for (const field of Object.keys(good)) {
        for (const wrong of [undefined, null, 7, true, {}, [good.email], () => 'x']) {
          const result = await signIn({ ...good, [field]: wrong });
          expect(result, `${field}: ${typeof wrong}`).toStrictEqual({ ok: false });
        }
      }
      for (const cookie of [null, 7, {}, ['a=b']]) {
        expect(await verify(cookie as unknown as string)).toBeNull();
      }
      expect((await signIn(good)).ok).toBe(true);
    });

    it('opens no session for a credential that is nobody’s', async () => {
      const { auth, db } = harness.accounts;
      const [email, password] = [randomEmail(), randomPassword()];
      const { issuer, subject, ...rest } = await auth.createCredential({ email, password });
      expect(rest).toEqual({ email });
      const identity = { issuer, subject };
      expect(await attempt(email, password)).toEqual({ ok: false });
      // Nor did trying make a person.
      const session = { ...identity, sessionRef: 'x', expiresAt: new Date() };
      expect(await resolveUser(db, session)).toBeNull();
      await expect(auth.createCredential({ email, password })).rejects.toMatchObject({
        code: 'CONFLICT',
        params: { field: 'email' },
      });
      await auth.deleteCredential(identity.subject);
      await auth.deleteCredential(identity.subject);
      expect(await attempt(email, password)).toEqual({ ok: false });
      expect((await auth.createCredential({ email, password })).subject).not.toBe(identity.subject);
    });

    it('takes a credential back with its sessions', async () => {
      const { email, password } = await person();
      const { cookie, session } = await signedIn(email, password);
      await harness.accounts.auth.deleteCredential(session.subject);
      expect(await verify(cookie)).toBeNull();
      expect(await attempt(email, password)).toEqual({ ok: false });
    });

    it.each([
      ['email', { email: 'no address' }],
      ['email', { email: '\u212Aemal@example.test' }],
      ['password', { length: 11 }],
      ['password', { length: 129 }],
    ])(
      'makes no credential with a wrong %s: %j',
      async (
        field,
        { email = randomEmail(), length = 24 }: { email?: string; length?: number },
      ) => {
        const long = Array.from({ length: 8 }, () => randomPassword().reveal()).join('');
        const call = harness.accounts.auth.createCredential({
          email,
          password: new Secret(long.slice(0, length)),
        });
        await expect(call).rejects.toMatchObject({ code: 'VALIDATION_FAILED', params: { field } });
      },
    );

    it('is not asked for a person that does not exist', async () => {
      const call = finishUser(
        harness.accounts,
        UserId.parse('00000000-0000-7000-8000-000000000000'),
        randomPassword(),
      );
      await expect(call).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
}
