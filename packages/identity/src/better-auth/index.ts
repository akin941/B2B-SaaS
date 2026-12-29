/** `AuthPort` with Better Auth behind it (ADR-0026). Nothing outside this directory imports it. */
import { AppError } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { isAPIError } from 'better-auth/api';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuthPort, SignInRefusal, SignInResult, VerifiedSession } from '../auth-port.ts';
import { checkAuthSettings, type AuthSettings } from '../config.ts';
import { invalid, isUniqueViolation } from '../errors.ts';
import { AuthBusyError, withHashSlot } from '../hash-slots.ts';
import { PASSWORD_HASHING, type Hashing } from '../password-hash.ts';
import {
  DEFAULT_SIGN_IN_LIMITS,
  DEFAULT_SUCCESS_LIMITS,
  InFlight,
  SignInLimiter,
  SuccessLimiter,
  type SignInLimits,
  type SuccessLimits,
} from '../rate-limit.ts';
import { findUserByIdentity, parseEmail } from '../users.ts';
import { cookiesNamed } from './cookie-header.ts';
import { endOldestSessions } from './database.ts';
import { createLibrary, PASSWORD_LENGTH, sessionCookieName } from './library.ts';

/** Who says so: stored with every person who signs in this way, so it never changes. */
export const LOCAL_ISSUER = 'local';

const MAX_TOUCH_INTERVAL_MS = 5 * 60_000;
const FAILED: SignInResult = Object.freeze({ ok: false });

/** What a sign-in learns while the library is at work on it. */
interface Opening {
  readonly client: string;
  readonly address: string;
  /** Of the session it is about to open, known before it is written. */
  token?: string;
  /** Why the session was refused although the password was right. */
  refusal?: 'user_disabled' | 'rate_limited';
  /** Takes the success back that was counted for it. */
  uncount?: () => void;
}

/** The error behind the library's own: a database that does not answer must stay recognisable. */
const original = (error: unknown): unknown =>
  isAPIError(error) && error.cause !== undefined ? error.cause : error;

/** What a browser would send back. */
const asCookieHeader = (setCookies: readonly string[]) =>
  setCookies.map((cookie) => cookie.split(';', 1)[0]).join('; ');

/** @throws AuthConfigError */
export async function createBetterAuthPort(
  db: AuthDb,
  settings: AuthSettings,
  {
    limits = DEFAULT_SIGN_IN_LIMITS,
    successes: successLimits = DEFAULT_SUCCESS_LIMITS,
    hashing = PASSWORD_HASHING,
  }: {
    readonly limits?: SignInLimits;
    readonly successes?: SuccessLimits;
    readonly hashing?: Hashing;
  } = {},
): Promise<AuthPort> {
  const { secureCookies } = checkAuthSettings(settings);
  const { idleTimeoutMs, absoluteTimeoutMs } = settings;
  const limiter = new SignInLimiter(limits);
  const successes = new SuccessLimiter(successLimits);
  const underWay = new InFlight(successLimits.attemptsPerClient);
  const personOf = (subject: string) =>
    db.withAuthTx((tx) => findUserByIdentity(tx, LOCAL_ISSUER, subject));
  const isActive = async (subject: string) => (await personOf(subject))?.status === 'active';

  const limited: Hashing = {
    hash: (password) => withHashSlot(settings, () => hashing.hash(password)),
    verify: (input) => withHashSlot(settings, () => hashing.verify(input)),
  };
  /** Of the sign-in this runs in. */
  const opening = new AsyncLocalStorage<Opening>();

  const library = createLibrary({
    db,
    secret: settings.secret.reveal(),
    origin: settings.origin,
    secureCookies,
    absoluteSeconds: Math.floor(absoluteTimeoutMs / 1000),
    hashing: limited,
    mayOpenSession: async ({ userId, token }) => {
      const mark = opening.getStore();
      if (mark) mark.token = token;
      if (!(await isActive(userId))) {
        if (mark) mark.refusal = 'user_disabled';
        return false;
      }
      if (!mark) return true;
      // The password was right and no session is written yet: here a success is counted, in one
      // step with the look at the limit, so that many at once do not pass together.
      const uncount = successes.take(mark.client, mark.address);
      if (uncount) mark.uncount = uncount;
      else mark.refusal = 'rate_limited';
      return uncount !== undefined;
    },
  });
  const { internalAdapter: store, adapter } = await library.$context;

  const named = (cookieHeader: string | undefined) =>
    typeof cookieHeader === 'string'
      ? cookiesNamed(cookieHeader, sessionCookieName(secureCookies))
      : [];

  /** The session of ONE cookie, if the library accepts it; whose it is has not been asked yet. */
  async function sessionOf(cookie: string | undefined) {
    if (cookie === undefined) return null;
    const headers = new Headers({ cookie });
    const found = await library.api.getSession({ headers }).catch((error: unknown) => {
      throw original(error);
    });
    return found?.session ?? null;
  }

  async function verifySession(cookieHeader: string | undefined): Promise<VerifiedSession | null> {
    // The name twice: one of them is not ours, and nothing says which. So nobody is signed in.
    const [cookie, ...more] = named(cookieHeader);
    const session = more.length === 0 ? await sessionOf(cookie) : null;
    if (!session) return null;
    const unused = Date.now() - session.updatedAt.getTime();
    if (unused >= idleTimeoutMs) {
      await store.deleteSession(session.token);
      return null;
    }
    if (!(await isActive(session.userId))) return null;
    // Not on every request. Nothing comes back when the session was revoked in the meantime.
    if (unused >= Math.min(MAX_TOUCH_INTERVAL_MS, idleTimeoutMs / 10)) {
      if (!(await store.updateSession(session.token, { updatedAt: new Date() }))) return null;
    }
    return {
      issuer: LOCAL_ISSUER,
      subject: session.userId,
      sessionRef: session.id,
      expiresAt: session.expiresAt,
    };
  }

  /** The cookies of a new session; `null` for whoever may not have one. */
  async function openSession(email: string, password: string): Promise<string[] | null> {
    try {
      const { headers } = await library.api.signInEmail({
        body: { email, password },
        returnHeaders: true,
      });
      return headers.getSetCookie();
    } catch (error) {
      // Unknown address, wrong password, and a session that was refused.
      if (isAPIError(error) && error.statusCode === 401) return null;
      throw error;
    }
  }

  /** Whether there was one. */
  async function discard(token: string | undefined): Promise<boolean> {
    if (token === undefined) return false;
    const where = [{ field: 'token', value: token }];
    return (await adapter.deleteMany({ model: 'session', where })) > 0;
  }

  /** One attempt that has its place; `refused` is told why. */
  async function attempt(
    { address, password, client }: { address?: string; password: string; client: string },
    refused: (why: SignInRefusal) => void,
  ): Promise<SignInResult> {
    // Before anything is counted or hashed.
    if (!successes.allows(client, address)) {
      refused({ reason: 'rate_limited', first: successes.firstRefusal(client, address) });
      return FAILED;
    }
    const uncountFailure = limiter.attempt(client, address);
    if (!uncountFailure) {
      refused({ reason: 'rate_limited', first: limiter.firstRefusal(client, address) });
      return FAILED;
    }
    if (address === undefined) {
      try {
        // As much work as for an address that nobody has.
        await limited.hash(password);
      } catch (error) {
        uncountFailure();
        throw error;
      }
      refused({ reason: 'bad_credentials' });
      return FAILED;
    }
    const mark: Opening = { client, address };
    try {
      const setCookies = await opening.run(mark, () => openSession(address, password));
      const session = setCookies && (await verifySession(asCookieHeader(setCookies)));
      if (session) {
        const now = Date.now();
        const { ended: endedSessions, over: overSessions } = await endOldestSessions(
          db,
          { id: session.sessionRef, userId: session.subject },
          successLimits.sessionsPerPerson,
          { now: new Date(now), lastUsed: new Date(now - idleTimeoutMs) },
        );
        uncountFailure();
        const takeBack = async () => {
          mark.uncount?.();
          await discard(mark.token);
        };
        return { ok: true, setCookies, session, endedSessions, overSessions, takeBack };
      }
      // A right password, and no session or one that was signed out everywhere in the meantime.
      mark.uncount?.();
      await discard(mark.token);
      if (mark.refusal === 'rate_limited') {
        uncountFailure();
        refused({ reason: 'rate_limited', first: successes.firstRefusal(client, address) });
      } else {
        const disabled = mark.refusal !== undefined || setCookies !== null;
        refused({ reason: disabled ? 'user_disabled' : 'bad_credentials' });
      }
      return FAILED;
    } catch (error) {
      // An outage, or too much to do: no failure of whoever is signing in, and nobody will ever
      // have the cookie of a session that was opened for it.
      uncountFailure();
      mark.uncount?.();
      await discard(mark.token).catch(() => undefined);
      throw original(error);
    }
  }

  /** The session goes with it, and the account: they refer to it. */
  const deleteCredential = (subject: string) =>
    adapter.delete({ model: 'user', where: [{ field: 'id', value: subject }] });

  return Object.freeze<AuthPort>({
    async signIn({ email, password, clientIp }, refused = () => undefined) {
      const given: readonly unknown[] = [email, password, clientIp];
      if (!given.every((value) => typeof value === 'string')) return FAILED;
      // Before anything is counted, because nothing is hashed: it says nothing about the address.
      if (password.length > PASSWORD_LENGTH.max) return FAILED;
      const leave = underWay.enter(clientIp);
      // At once, without a place in the queue for the hashes, which is everybody's.
      if (!leave) throw new AuthBusyError();
      try {
        const address = parseEmail(email);
        const input = { password, client: clientIp, ...(address !== undefined && { address }) };
        return await attempt(input, refused);
      } finally {
        leave();
      }
    },

    verifySession,

    async signOut(cookieHeader) {
      let ended = false;
      // Every one that lives, should there be several: "signed out" is then true of each of them.
      for (const cookie of new Set(named(cookieHeader))) {
        const session = await sessionOf(cookie);
        // Not left to the library: it keeps a failure to itself and clears the cookie.
        if (await discard(session?.token)) ended = true;
      }
      const { headers } = await library.api.signOut({
        headers: new Headers(),
        returnHeaders: true,
      });
      return { clearCookies: headers.getSetCookie(), ended };
    },

    async revokeAllSessions(subject) {
      await store.deleteUserSessions(subject);
    },

    async createCredential({ email, password }) {
      const address = parseEmail(email);
      if (address === undefined) throw invalid('email');
      const { length } = password.reveal();
      if (length < PASSWORD_LENGTH.min || length > PASSWORD_LENGTH.max) throw invalid('password');
      const hash = await limited.hash(password.reveal());
      const taken = await store.findUserByEmail(address);
      if (taken) await removeAbandoned(taken.user);

      const { id: subject } = await store
        .createUser(
          { email: address, name: '', emailVerified: false },
          { method: 'email-password' },
        )
        .catch((error: unknown) => {
          throw isUniqueViolation(error) ? new AppError('CONFLICT', { field: 'email' }) : error;
        });
      try {
        await store.linkAccount({
          userId: subject,
          accountId: subject,
          providerId: 'credential',
          password: hash,
        });
      } catch (error) {
        // What stays if this fails too has no password, and is nobody's.
        await deleteCredential(subject).catch(() => undefined);
        throw error;
      }
      return { issuer: LOCAL_ISSUER, subject, email: address };
    },

    deleteCredential,
  });

  /**
   * A process that ended between the credential and the person leaves one that nobody can use and
   * that keeps the address. An old one is taken away, never taken over: its password is unknown.
   * @throws AppError CONFLICT where it is a person's, or so new that somebody may be about to use it
   */
  async function removeAbandoned(user: { id: string; createdAt: Date }): Promise<void> {
    const age = Date.now() - user.createdAt.getTime();
    if (age < ABANDONED_AFTER_MS || (await personOf(user.id))) {
      throw new AppError('CONFLICT', { field: 'email' });
    }
    await deleteCredential(user.id);
  }
}

/** Well beyond the time limits of the two transactions that make a person. */
const ABANDONED_AFTER_MS = 30 * 60_000;
