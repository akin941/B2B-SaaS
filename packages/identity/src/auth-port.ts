/**
 * Which person is this? The one question the rest of the product asks about signing in (ADR-0014).
 * No type of the library behind it appears here, and no role, tenant or organization: those are
 * looked up on every request, never kept with a session.
 */
import type { Secret } from '@aibos/config';

/** A session the port has just checked against the database. */
export interface VerifiedSession {
  readonly issuer: string;
  readonly subject: string;
  /** Names the session for as long as it lives. Not a secret, and never the value of the cookie. */
  readonly sessionRef: string;
  /** Over at this time at the latest; sooner when it is not used, signed out or revoked. */
  readonly expiresAt: Date;
}

/** A way to sign in, and the address it is for: it goes to nobody with another one. */
export interface Credential {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
}

/** A refusal gives no reason, on purpose: whoever is asked must not say which one it was. */
export type SignInResult =
  | { readonly ok: true; readonly setCookies: readonly string[]; readonly session: VerifiedSession }
  | { readonly ok: false };

/**
 * An operation rejects only when it could not be done, for example without a database: that is
 * never the same as "not signed in" or "wrong password".
 */
export interface AuthPort {
  /**
   * Every success makes a new session. The caller sends `setCookies` as they are.
   *
   * Each value is looked at, whatever its type. That there is an input at all is the caller's
   * business: the types demand it, and the route has checked the body.
   *
   * @throws AppError UNAVAILABLE (`AuthBusyError`) where too many passwords are being checked: no
   * refusal, and it counts against nobody
   */
  signIn(input: {
    readonly email: string;
    readonly password: string;
    readonly clientIp: string;
  }): Promise<SignInResult>;
  /** `null` for anything but a living session of a person who is not disabled. */
  verifySession(cookieHeader: string | undefined): Promise<VerifiedSession | null>;
  /** Resolves once the session is gone from the database. */
  signOut(cookieHeader: string | undefined): Promise<{ readonly clearCookies: readonly string[] }>;
  revokeAllSessions(subject: string): Promise<void>;
  /**
   * A way to sign in that belongs to nobody yet: it opens no session until a person has the
   * identity it returns. Only `provisionUser` and `finishUser` call it.
   *
   * @throws AppError VALIDATION_FAILED; CONFLICT where the address has a credential; UNAVAILABLE as
   * `signIn`
   */
  createCredential(input: {
    readonly email: string;
    readonly password: Secret;
  }): Promise<Credential>;
  /** Takes a credential back, with its sessions. One that is not there is no error. */
  deleteCredential(subject: string): Promise<void>;
}
