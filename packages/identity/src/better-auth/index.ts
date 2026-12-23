/** `AuthPort` with Better Auth behind it (ADR-0026). Nothing outside this directory imports it. */
import { AppError } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { isAPIError } from 'better-auth/api';
import type { AuthPort, SignInResult, VerifiedSession } from '../auth-port.ts';
import type { AuthSettings } from '../config.ts';
import { invalid, isUniqueViolation } from '../errors.ts';
import { DEFAULT_SIGN_IN_LIMITS, SignInLimiter, type SignInLimits } from '../rate-limit.ts';
import { findUserByIdentity, parseEmail } from '../users.ts';
import { createLibrary, LIBRARY_HASHING, PASSWORD_LENGTH, type Hashing } from './library.ts';

/** Who says so: stored with every person who signs in this way, so it never changes. */
export const LOCAL_ISSUER = 'local';

/** Names what is wrong, never a value. */
export class AuthConfigError extends Error {
  override readonly name = 'AuthConfigError';
}

const MIN_SECRET_LENGTH = 32;
const MAX_TOUCH_INTERVAL_MS = 5 * 60_000;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const FAILED: SignInResult = Object.freeze({ ok: false });

/** Whether the cookie is `Secure`; anything but a plain origin is refused. */
function secureCookies({ origin, allowInsecureLoopback }: AuthSettings): boolean {
  const url = URL.canParse(origin) ? new URL(origin) : undefined;
  if (url?.origin !== origin) throw new AuthConfigError('The origin is not an origin');
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:' && allowInsecureLoopback && LOOPBACK.includes(url.hostname)) {
    return false;
  }
  throw new AuthConfigError('The origin must be https');
}

function check(settings: AuthSettings): void {
  if (settings.secret.reveal().length < MIN_SECRET_LENGTH) {
    throw new AuthConfigError(
      `The secret must have at least ${String(MIN_SECRET_LENGTH)} characters`,
    );
  }
  const { idleTimeoutMs, absoluteTimeoutMs } = settings;
  const whole = [idleTimeoutMs, absoluteTimeoutMs].every((ms) => Number.isInteger(ms));
  if (!whole || idleTimeoutMs < 1000 || absoluteTimeoutMs < idleTimeoutMs) {
    throw new AuthConfigError(
      'The idle limit of a session is above its absolute limit, or no time',
    );
  }
  // The library reads these itself: one switches telemetry on, one replaces the secret, whatever
  // it was told in code.
  const foreign = Object.keys(process.env).filter((name) => name.startsWith('BETTER_AUTH_'));
  if (foreign.length > 0) {
    throw new AuthConfigError(`Must not be set in the environment: ${foreign.sort().join(', ')}`);
  }
}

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
    hashing = LIBRARY_HASHING,
  }: { readonly limits?: SignInLimits; readonly hashing?: Hashing } = {},
): Promise<AuthPort> {
  check(settings);
  const { idleTimeoutMs, absoluteTimeoutMs } = settings;
  const limiter = new SignInLimiter(limits);
  const personOf = (subject: string) =>
    db.withAuthTx((tx) => findUserByIdentity(tx, LOCAL_ISSUER, subject));
  const isActive = async (subject: string) => (await personOf(subject))?.status === 'active';

  const library = createLibrary({
    db,
    secret: settings.secret.reveal(),
    origin: settings.origin,
    secureCookies: secureCookies(settings),
    absoluteSeconds: Math.floor(absoluteTimeoutMs / 1000),
    hashing,
    mayOpenSession: isActive,
  });
  const { internalAdapter: store, adapter } = await library.$context;

  /** The session of a cookie that the library accepts; whose it is has not been asked yet. */
  async function sessionOf(cookieHeader: string | undefined) {
    const headers = cookieHeader ? headersWith(cookieHeader) : undefined;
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

  /** The session goes with it, and the account: they refer to it. */
  const deleteCredential = (subject: string) =>
    adapter.delete({ model: 'user', where: [{ field: 'id', value: subject }] });

  return Object.freeze<AuthPort>({
    async signIn({ email, password, clientIp }) {
      const address = parseEmail(email);
      const uncount = limiter.attempt(clientIp, address);
      // Of its length nothing is learned about the address.
      if (!uncount || password.length > PASSWORD_LENGTH.max) return FAILED;
      if (address === undefined) {
        // As much work as for an address that nobody has.
        await hashing.hash(password);
        return FAILED;
      }
      let setCookies: string[];
      try {
        const { headers } = await library.api.signInEmail({
          body: { email: address, password },
          returnHeaders: true,
        });
        setCookies = headers.getSetCookie();
      } catch (error) {
        // Unknown address, wrong password, and a session that was refused.
        if (isAPIError(error) && error.statusCode === 401) return FAILED;
        // Not a failure of whoever is signing in: an outage must not lock them out after it.
        uncount();
        throw original(error);
      }
      const session = await verifySession(asCookieHeader(setCookies));
      // Disabled or signed out everywhere between the two.
      if (!session) return FAILED;
      uncount();
      return { ok: true, setCookies, session };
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
      const hash = await hashing.hash(password.reveal());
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
      return { issuer: LOCAL_ISSUER, subject };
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
