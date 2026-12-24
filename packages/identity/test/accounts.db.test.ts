/** Where making a person can stop half-way, and what each place leaves behind. */
import { newId } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { Secret } from '@aibos/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createUser,
  findUserByEmail,
  finishUser,
  provisionUser,
  type Accounts,
  type AuthPort,
} from '../src/index.ts';
import * as identity from '../src/index.ts';
import { createBetterAuthPort } from '../src/better-auth/index.ts';
import { linkIdentity } from '../src/users.ts';
import {
  failing,
  openTestDatabase,
  QUICK_HASHING,
  randomEmail,
  randomPassword,
  testSettings,
  type TestDatabase,
} from './support/database.ts';

let database: TestDatabase;
let db: AuthDb;
let auth: AuthPort;
let accounts: Accounts;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.auth;
  auth = await createBetterAuthPort(db, testSettings(), {
    hashing: QUICK_HASHING,
  });
  accounts = { db, auth };
});
afterAll(async () => {
  await database.close();
});

const input = () => ({ email: randomEmail(), displayName: 'Someone', password: randomPassword() });
type Input = ReturnType<typeof input>;
let nextIp = 0;
const canSignIn = async ({ email, password }: Pick<Input, 'email' | 'password'>) => {
  const clientIp = `10.2.0.${String(nextIp++)}`;
  return (await auth.signIn({ email, password: password.reveal(), clientIp })).ok;
};
const person = (email: string) => db.withAuthTx((tx) => findUserByEmail(tx, email));
const credentials = async (email: string): Promise<{ id: string; accounts: number }[]> =>
  (
    await database.superuser.query<{ id: string; accounts: number }>(
      `SELECT "id", (SELECT count(*)::int FROM auth."account" a WHERE a."userId" = u."id") AS accounts
       FROM auth."user" u WHERE "email" = $1`,
      [email],
    )
  ).rows;

const lost = () => new Error('the connection was lost');

describe('making a person', () => {
  it('gives them a way to sign in', async () => {
    const wanted = input();
    const user = await provisionUser(accounts, wanted);
    expect(user).toMatchObject({ email: wanted.email, status: 'active', version: 1 });
    expect(await canSignIn(wanted)).toBe(true);
  });

  it.each<[string, Partial<Input>, string]>([
    ['email', { email: 'no address' }, 'email'],
    ['name', { displayName: ' ' }, 'displayName'],
    ['password', { password: new Secret('short') }, 'password'],
  ])('leaves nothing with a wrong %s', async (_, change, field) => {
    const wanted = { ...input(), ...change };
    const call = provisionUser(accounts, wanted);
    await expect(call).rejects.toMatchObject({ code: 'VALIDATION_FAILED', params: { field } });
    expect(await credentials(wanted.email)).toEqual([]);
    if (field !== 'email') expect(await person(wanted.email)).toBeUndefined();
  });

  it('refuses an address that a person has, and leaves that person as they were', async () => {
    const wanted = input();
    await provisionUser(accounts, wanted);
    const again = { ...wanted, email: wanted.email.toUpperCase(), password: randomPassword() };
    const call = provisionUser(accounts, again);
    await expect(call).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'email' } });
    expect(await canSignIn(wanted)).toBe(true);
    expect(await canSignIn(again)).toBe(false);
  });

  it('makes one person of two calls at once', async () => {
    const [one, other] = [input(), input()];
    other.email = one.email;
    const results = await Promise.allSettled([one, other].map((w) => provisionUser(accounts, w)));
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await credentials(one.email)).toHaveLength(1);
    const winner = results[0]?.status === 'fulfilled' ? [true, false] : [false, true];
    expect([await canSignIn(one), await canSignIn(other)]).toEqual(winner);
  });

  // The person's transaction is the second: the first looks the address up.
  it('takes the credential back when the person could not be written', async () => {
    const [wanted, failure] = [input(), lost()];
    const own = { auth, db: failing(db, 2, 'before', failure) };
    await expect(provisionUser(own, wanted)).rejects.toBe(failure);
    expect(await person(wanted.email)).toBeUndefined();
    expect(await credentials(wanted.email)).toEqual([]);
    expect(await canSignIn(wanted)).toBe(false);
    // Nothing is in the way of another try.
    await provisionUser(accounts, wanted);
    expect(await canSignIn(wanted)).toBe(true);
  });

  it('finds the person whose commit went unanswered, instead of making one again', async () => {
    const wanted = input();
    const user = await provisionUser({ auth, db: failing(db, 2, 'after', lost()) }, wanted);
    expect(user).toEqual(await person(wanted.email));
    expect(await canSignIn(wanted)).toBe(true);
  });

  it('leaves a credential that is nobody’s when nothing answers any more', async () => {
    const [wanted, failure] = [input(), lost()];
    const own = { auth, db: failing(db, 2, 'before', failure, Infinity) };
    await expect(provisionUser(own, wanted)).rejects.toBe(failure);
    expect(await credentials(wanted.email)).toHaveLength(1);
    expect(await person(wanted.email)).toBeUndefined();
    expect(await canSignIn(wanted)).toBe(false);
  });

  it('reports the first failure when the credential cannot be taken back either', async () => {
    const [wanted, failure] = [input(), lost()];
    const own = {
      auth: { ...auth, deleteCredential: () => Promise.reject(new Error('neither')) },
      db: failing(db, 2, 'before', failure),
    };
    await expect(provisionUser(own, wanted)).rejects.toBe(failure);
    expect(await canSignIn(wanted)).toBe(false);
  });

  it('replaces what a process left that ended half-way, once it is old, with its password', async () => {
    const [old, wanted] = [input(), input()];
    wanted.email = old.email;
    const { subject } = await auth.createCredential(old);
    const soon = provisionUser(accounts, wanted);
    await expect(soon).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'email' } });
    expect(await credentials(old.email)).toMatchObject([{ id: subject }]);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 60_000 });
    try {
      await provisionUser(accounts, wanted);
    } finally {
      vi.useRealTimers();
    }
    expect(await credentials(old.email)).not.toMatchObject([{ id: subject }]);
    expect([await canSignIn(old), await canSignIn(wanted)]).toEqual([false, true]);
  });

  it('never takes the credential of a person for one that was left behind', async () => {
    const wanted = input();
    await provisionUser(accounts, wanted);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 60_000 });
    try {
      const call = auth.createCredential({ ...wanted, password: randomPassword() });
      await expect(call).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      vi.useRealTimers();
    }
    expect(await canSignIn(wanted)).toBe(true);
  });

  // The library writes two rows; each is a transaction of its own.
  it('leaves no credential of which only the first half was written', async () => {
    const [wanted, failure] = [input(), lost()];
    // The look-up of the address, the user, the account.
    const own = await createBetterAuthPort(failing(db, 3, 'before', failure), testSettings(), {
      hashing: QUICK_HASHING,
    });
    await expect(own.createCredential(wanted)).rejects.toBe(failure);
    expect(await credentials(wanted.email)).toEqual([]);
  });
});

describe('a person without a way to sign in', () => {
  const half = async () => {
    const wanted = input();
    return { ...wanted, user: await db.withAuthTx((tx) => createUser(tx, wanted)) };
  };

  it('is finished by finishUser alone, never by trying to sign in', async () => {
    const { user, ...wanted } = await half();
    expect(await canSignIn(wanted)).toBe(false);
    // Nor by provisioning, which would not know that it is the same person.
    await expect(provisionUser(accounts, wanted)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await credentials(wanted.email)).toEqual([]);

    const requestId = newId();
    expect(await finishUser(accounts, user.id, wanted.password, requestId)).toEqual({
      ...{ ...user, version: 2 },
    });
    const { rows } = await database.superuser.query(
      'SELECT event_key, user_id FROM app.platform_audit_event WHERE request_id = $1',
      [requestId],
    );
    expect(rows).toEqual([{ event_key: 'user.credential_given', user_id: user.id }]);
    expect(await canSignIn(wanted)).toBe(true);
    const again = finishUser(accounts, user.id, randomPassword());
    await expect(again).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'userId' } });
    expect(await canSignIn(wanted)).toBe(true);
  });

  it('keeps no credential when the link could not be written, and one when it was', async () => {
    const [refused, unanswered, failure] = [await half(), await half(), lost()];
    const before = { auth, db: failing(db, 2, 'before', failure) };
    await expect(finishUser(before, refused.user.id, refused.password)).rejects.toBe(failure);
    expect(await credentials(refused.email)).toEqual([]);
    expect(await canSignIn(refused)).toBe(false);

    const after = { auth, db: failing(db, 2, 'after', failure) };
    const user = await finishUser(after, unanswered.user.id, unanswered.password);
    expect(user).toEqual({ ...unanswered.user, version: 2 });
    expect(await canSignIn(unanswered)).toBe(true);
  });

  it('is made with a credential in one statement, or refused for one that is taken', async () => {
    const wanted = input();
    const credential = {
      ...{ issuer: 'https://issuer.example.test', subject: newId() },
      email: wanted.email,
    };
    const make = (email: string, change: object = {}) =>
      db.withAuthTx((tx) =>
        createUser(tx, { ...wanted, email, credential: { ...credential, email, ...change } }),
      );
    await make(wanted.email);
    const taken = make(randomEmail());
    await expect(taken).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'identity' } });
    const empty = make(randomEmail(), { subject: '' });
    await expect(empty).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const foreign = make(randomEmail(), { email: wanted.email });
    await expect(foreign).rejects.toMatchObject({ params: { field: 'email' } });
  });

  it('does not get the credential of another address', async () => {
    const [victim, attacker] = [await half(), input()];
    const credential = await auth.createCredential(attacker);
    const cross = linkIdentity(db, victim.user.id, credential, newId());
    await expect(cross).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { field: 'email' },
    });
    expect(await canSignIn(attacker)).toBe(false);
    // The package offers no such link at all, and the right one still works.
    expect(Object.keys(identity)).not.toContain('linkIdentity');
    expect(Object.keys(identity)).toEqual(expect.arrayContaining(['provisionUser', 'finishUser']));
    await finishUser(accounts, victim.user.id, victim.password);
    expect(await canSignIn(victim)).toBe(true);
  });
});
