/** Where making a person can stop half-way, and what each place leaves behind. */
import { newId } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { Secret } from '@aibos/config';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createUser,
  findUserByEmail,
  finishUser,
  provisionUser,
  type Accounts,
  type AuthPort,
} from '../src/index.ts';
import { createBetterAuthPort } from '../src/better-auth/index.ts';
import {
  openTestDatabase,
  randomEmail,
  randomPassword,
  type TestDatabase,
} from './support/database.ts';

let database: TestDatabase;
let db: AuthDb;
let auth: AuthPort;
let accounts: Accounts;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.auth;
  auth = await createBetterAuthPort(db, {
    secret: new Secret(randomBytes(32).toString('hex')),
    ...{ origin: 'https://app.example.test', allowInsecureLoopback: false },
    ...{ idleTimeoutMs: 60_000, absoluteTimeoutMs: 600_000 },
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

/** `db` whose nth transaction ends in `failure`: before it began, or after it was committed. */
function failing(nth: number, when: 'before' | 'after', failure: Error, last = nth): AuthDb {
  let calls = 0;
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    calls += 1;
    const fails = calls >= nth && calls <= last;
    if (fails && when === 'before') throw failure;
    const result = await run();
    if (fails) throw failure;
    return result;
  };
  return {
    withAuthTx: (fn) => wrap(() => db.withAuthTx(fn)),
    withUserTx: (id, fn) => wrap(() => db.withUserTx(id, fn)),
    ping: () => db.ping(),
    close: () => db.close(),
  };
}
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
    const own = { auth, db: failing(2, 'before', failure) };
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
    const user = await provisionUser({ auth, db: failing(2, 'after', lost()) }, wanted);
    expect(user).toEqual(await person(wanted.email));
    expect(await canSignIn(wanted)).toBe(true);
  });

  it('leaves a credential that is nobody’s when nothing answers any more', async () => {
    const [wanted, failure] = [input(), lost()];
    const own = { auth, db: failing(2, 'before', failure, Infinity) };
    await expect(provisionUser(own, wanted)).rejects.toBe(failure);
    expect(await credentials(wanted.email)).toHaveLength(1);
    expect(await person(wanted.email)).toBeUndefined();
    expect(await canSignIn(wanted)).toBe(false);
  });

  it('reports the first failure when the credential cannot be taken back either', async () => {
    const [wanted, failure] = [input(), lost()];
    const own = {
      auth: { ...auth, deleteCredential: () => Promise.reject(new Error('neither')) },
      db: failing(2, 'before', failure),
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
    const own = await createBetterAuthPort(failing(3, 'before', failure), {
      secret: new Secret(randomBytes(32).toString('hex')),
      ...{ origin: 'https://app.example.test', allowInsecureLoopback: false },
      ...{ idleTimeoutMs: 60_000, absoluteTimeoutMs: 600_000 },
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

    expect(await finishUser(accounts, user.id, wanted.password)).toEqual({ ...user, version: 2 });
    expect(await canSignIn(wanted)).toBe(true);
    const again = finishUser(accounts, user.id, randomPassword());
    await expect(again).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'userId' } });
    expect(await canSignIn(wanted)).toBe(true);
  });

  it('keeps no credential when the link could not be written, and one when it was', async () => {
    const [refused, unanswered, failure] = [await half(), await half(), lost()];
    const before = { auth, db: failing(2, 'before', failure) };
    await expect(finishUser(before, refused.user.id, refused.password)).rejects.toBe(failure);
    expect(await credentials(refused.email)).toEqual([]);
    expect(await canSignIn(refused)).toBe(false);

    const after = { auth, db: failing(2, 'after', failure) };
    const user = await finishUser(after, unanswered.user.id, unanswered.password);
    expect(user).toEqual({ ...unanswered.user, version: 2 });
    expect(await canSignIn(unanswered)).toBe(true);
  });

  it('is made with an identity in one statement, or refused for one that is taken', async () => {
    const identity = { issuer: 'https://issuer.example.test', subject: newId() };
    const make = (change: object = {}) =>
      db.withAuthTx((tx) => createUser(tx, { ...input(), identity, ...change }));
    await make();
    await expect(make()).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'identity' } });
    const empty = make({ identity: { ...identity, subject: '' } });
    await expect(empty).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
