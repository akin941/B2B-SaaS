/** `AuthPort` with Better Auth behind it (ADR-0026). Nothing outside this directory imports it. */
import { AppError } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { isAPIError } from 'better-auth/api';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuthPort, SignInResult, VerifiedSession } from '../auth-port.ts';
import { checkAuthSettings, type AuthSettings } from '../config.ts';
import { invalid, isUniqueViolation } from '../errors.ts';
import { withHashSlot } from '../hash-slots.ts';
import { PASSWORD_HASHING, type Hashing } from '../password-hash.ts';
import { DEFAULT_SIGN_IN_LIMITS, SignInLimiter, type SignInLimits } from '../rate-limit.ts';
import { findUserByIdentity, parseEmail } from '../users.ts';
import { createLibrary, PASSWORD_LENGTH } from './library.ts';

/** Who says so: stored with every person who signs in this way, so it never changes. */
export const LOCAL_ISSUER = 'local';

const MAX_TOUCH_INTERVAL_MS = 5 * 60_000;
const FAILED: SignInResult = Object.freeze({ ok: false });

/** The error behind the library's own: a database that does not answer must stay recognisable. */
const original = (error: unknown): unknown =>
  isAPIError(error) && error.cause !== undefined ? error.cause : error;

/** What a browser would send back. */
const asCookieHeader = (setCookies: readonly string[]) =>
  setCookies.map((cookie) => cookie.split(';', 1)[0]).join('; ');

function headersWith(cookie: string): Headers | undefined {
  try {
    return new Headers({ cookie });
  } catch {
    // Characters that no header can carry.
    return undefined;
  }
}

/** @throws AuthConfigError */
export async function createBetterAuthPort(
  db: AuthDb,
  settings: AuthSettings,
  {
    limits = DEFAULT_SIGN_IN_LIMITS,
    hashing = PASSWORD_HASHING,
  }: { readonly limits?: SignInLimits; readonly hashing?: Hashing } = {},
): Promise<AuthPort> {
  const { secureCookies } = checkAuthSettings(settings);
  const { idleTimeoutMs, absoluteTimeoutMs } = settings;
  const limiter = new SignInLimiter(limits);
  const personOf = (subject: string) =>
    db.withAuthTx((tx) => findUserByIdentity(tx, LOCAL_ISSUER, subject));
  const isActive = async (subject: string) => (await personOf(subject))?.status === 'active';

  const limited: Hashing = {
    hash: (password) => withHashSlot(settings, () => hashing.hash(password)),
    verify: (input) => withHashSlot(settings, () => hashing.verify(input)),
  };
  /** Of the sign-in this runs in: the session it is about to open, known before it is written. */
  const opening = new AsyncLocalStorage<{ token?: string }>();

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
      return isActive(userId);
    },
  });
  const { internalAdapter: store, adapter } = await library.$context;

  /** The session of a cookie that the library accepts; whose it is has not been asked yet. */
  async function sessionOf(cookieHeader: string | undefined) {
    const headers = typeof cookieHeader === 'string' ? headersWith(cookieHeader) : undefined;
    if (!headers) return null;
    const found = await library.api.getSession({ headers }).catch((error: unknown) => {
      throw original(error);
    });
    return found?.session ?? null;
  }

  async function verifySession(cookieHeader: string | undefined): Promise<VerifiedSession | null> {
    const session = await sessionOf(cookieHeader);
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

  async function discard(token: string | undefined): Promise<void> {
    if (token === undefined) return;
    await adapter.deleteMany({ model: 'session', where: [{ field: 'token', value: token }] });
  }

  /** The session goes with it, and the account: they refer to it. */
  const deleteCredential = (subject: string) =>
    adapter.delete({ model: 'user', where: [{ field: 'id', value: subject }] });

  return Object.freeze<AuthPort>({
    async signIn({ email, password, clientIp }) {
      const given: readonly unknown[] = [email, password, clientIp];
      if (!given.every((value) => typeof value === 'string')) return FAILED;
      // Before anything is counted, because nothing is hashed: it says nothing about the address.
      if (password.length > PASSWORD_LENGTH.max) return FAILED;
      const address = parseEmail(email);
      const uncount = limiter.attempt(clientIp, address);
      if (!uncount) return FAILED;
      const mark: { token?: string } = {};
      try {
        if (address === undefined) {
          // As much work as for an address that nobody has.
          await limited.hash(password);
          return FAILED;
        }
        const setCookies = await opening.run(mark, () => openSession(address, password));
        const session = setCookies && (await verifySession(asCookieHeader(setCookies)));
        if (session) {
          uncount();
          return { ok: true, setCookies, session };
        }
        // Disabled or signed out everywhere in the meantime.
        await discard(mark.token);
        return FAILED;
      } catch (error) {
        // An outage, or too much to do: no failure of whoever is signing in, and nobody will ever
        // have the cookie of a session that was opened for it.
        uncount();
        await discard(mark.token).catch(() => undefined);
        throw original(error);
      }
    },

    verifySession,

    async signOut(cookieHeader) {
      const session = await sessionOf(cookieHeader);
      // Not left to the library: it keeps a failure to itself and clears the cookie.
      if (session) await store.deleteSession(session.token);
      const { headers } = await library.api.signOut({
        headers: new Headers(),
        returnHeaders: true,
      });
      return { clearCookies: headers.getSetCookie() };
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
