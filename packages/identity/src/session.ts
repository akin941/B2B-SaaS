/** Who is calling, and for which tenant: asked of the database on every request, never kept. */
import { AppError, type RequestId, type TenantContext, type UserId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { findActiveTenant } from './active-tenant.ts';
import type { AuthPort, VerifiedSession } from './auth-port.ts';
import { resolveUser } from './users.ts';

/** What a resolver may look at: no framework type, and never the body. */
export interface SessionRequest {
  readonly requestId: RequestId;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

/** A signed-in person. No tenant: that is resolved separately, on every request. */
export interface ResolvedSession {
  readonly userId: UserId;
  /** Names the session, for our own records. It is not the cookie and opens nothing. */
  readonly sessionId: string;
  /** Over at this time at the latest. */
  readonly expiresAt: Date;
}

/**
 * Both ports reject, with `UNAVAILABLE`, when the database did not answer: that says nothing about
 * the person, so it is never `null`.
 */
export interface SessionResolver {
  /** `null` when there is no valid session. */
  resolve(request: SessionRequest): Promise<ResolvedSession | null>;
}

export interface TenantContextResolver {
  /**
   * The context of the person's active tenant, from a membership just verified in the database and
   * made by `issueTenantContext`, with the request id given here; `null` when there is none.
   */
  resolve(
    session: Pick<ResolvedSession, 'userId' | 'sessionId'> & { readonly requestId: RequestId },
  ): Promise<TenantContext | null>;
}

/** It could not be found out. `cause` is for the log: a client learns that it may try again. */
export class UnansweredError extends AppError {
  constructor(cause: unknown) {
    super('UNAVAILABLE');
    this.cause = cause;
  }
}

/** Whatever `work` rejects with, but for what is an answer to the client already. */
export async function answered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof AppError ? error : new UnansweredError(error);
  }
}

/**
 * THE place where a session and a person meet; signing in uses it as well. Whatever is to bind the
 * one to the other (ADR-0026, a signature over both) is checked here and nowhere else.
 */
export async function personOf(
  db: AuthDb,
  session: VerifiedSession,
): Promise<ResolvedSession | null> {
  const userId = await resolveUser(db, session);
  return (
    userId && { userId, sessionId: session.sessionRef, expiresAt: new Date(session.expiresAt) }
  );
}

export function createSessionResolver({
  auth,
  authDb,
}: {
  readonly auth: AuthPort;
  readonly authDb: AuthDb;
}): SessionResolver {
  return {
    resolve: ({ headers: { cookie } }) =>
      answered(async () => {
        if (typeof cookie !== 'string') return null;
        const session = await auth.verifySession(cookie);
        return session && personOf(authDb, session);
      }),
  };
}

export function createTenantContextResolver({
  db,
  authDb,
}: {
  /** The one the context is for: no other accepts it. */
  readonly db: Db;
  readonly authDb: AuthDb;
}): TenantContextResolver {
  return {
    resolve: ({ userId, sessionId, requestId }) =>
      answered(async () => {
        const active = await authDb.withUserTx(userId, (tx) =>
          findActiveTenant(tx, { userId, sessionId }),
        );
        if (!active) return null;
        const { tenantId, membershipId } = active;
        // From the row, and from nothing that the request says.
        return issueTenantContext(db, {
          tenantId,
          actor: { type: 'human', userId, membershipId },
          requestId,
        });
      }),
  };
}
