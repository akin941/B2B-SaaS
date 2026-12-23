/**
 * Signing in and out, and choosing the tenant to work in: what the session routes do, with the
 * audit event of each. An event shares the transaction of what it describes wherever that is our
 * own; README.md says what happens to each act when its event cannot be written.
 */
import { recordPlatformAudit, type PlatformAuditEntry } from '@aibos/audit';
import { AppError, type MembershipId, type RequestId } from '@aibos/contracts';
import type { AuthDb, AuthTx } from '@aibos/db/bootstrap';
import { chooseTenant, findActiveTenant, forgetTenants, type SessionOf } from './active-tenant.ts';
import type { AuthPort, SignInRefusal } from './auth-port.ts';
import { availableTenants, type AvailableTenant } from './memberships.ts';
import { answered, personOf, type ResolvedSession } from './session.ts';
import { findUserById, type User } from './users.ts';

/** What a signed-in person may know about their own session. */
export interface SessionView {
  readonly person: Pick<User, 'id' | 'displayName' | 'email'>;
  readonly memberships: readonly AvailableTenant[];
  /** One of these, or null: with several the person chooses, and nothing is guessed. */
  readonly activeMembershipId: MembershipId | null;
}

/** Which request it was, and the resolved address it came from (never a header of the client). */
export interface Caller {
  readonly requestId: RequestId;
  readonly clientIp: string;
}

export interface Sessions {
  /**
   * `null` for every refusal, whatever its reason. `takeBack` ends the session again, where the
   * cookies cannot be sent; its event stays.
   * @throws AppError UNAVAILABLE where it could not be done: there is then no session
   */
  signIn(
    input: { readonly email: string; readonly password: string },
    caller: Caller,
  ): Promise<{
    readonly setCookies: readonly string[];
    readonly view: SessionView;
    readonly takeBack: () => Promise<void>;
  } | null>;
  /** @throws AppError UNAVAILABLE where the session could not be ended */
  signOut(session: ResolvedSession, cookie: string | undefined, caller: Caller): Promise<string[]>;
  /** @throws AppError UNAUTHENTICATED where the person has been disabled in the meantime */
  view(session: ResolvedSession): Promise<SessionView>;
  /** @throws AppError NOT_FOUND for whatever is no membership this person has access by now */
  selectTenant(
    session: ResolvedSession,
    membershipId: MembershipId,
    caller: Caller,
  ): Promise<SessionView>;
  /** One event for all the requests of a session that a limit refuses in a window. Never rejects. */
  limited(session: ResolvedSession, caller: Caller): Promise<void>;
}

/** `null` where the person is disabled. */
async function viewOf(tx: AuthTx, session: SessionOf): Promise<SessionView | null> {
  const user = await findUserById(tx, session.userId);
  if (user?.status !== 'active') return null;
  const memberships = await availableTenants(tx, session.userId);
  const active = await findActiveTenant(tx, session);
  const { id, displayName, email } = user;
  return {
    person: { id, displayName, email },
    memberships,
    // It is read after the list, and may have ended or begun between the two.
    activeMembershipId:
      memberships.find(({ membershipId }) => membershipId === active?.membershipId)?.membershipId ??
      null,
  };
}

export function createSessions({
  auth,
  authDb,
  failed,
}: {
  readonly auth: AuthPort;
  readonly authDb: AuthDb;
  /**
   * What had to be done had been done, and then this could not be: `audit`, the event of it;
   * `clean-up`, a row that opens nothing and stays.
   */
  readonly failed: (what: 'audit' | 'clean-up', error: unknown, requestId: RequestId) => void;
}): Sessions {
  /** In a transaction of its own, for what is decided already: it changes no answer. */
  async function note(entry: PlatformAuditEntry, requestId: RequestId): Promise<void> {
    try {
      await authDb.withAuthTx((tx) => recordPlatformAudit(tx, entry));
    } catch (error) {
      failed('audit', error, requestId);
    }
  }

  async function refused(why: SignInRefusal | undefined, caller: Caller): Promise<null> {
    // Nothing was tried, or the limit has said so once already: no write for each such request.
    if (!why || (why.reason === 'rate_limited' && !why.first)) return null;
    const outcome = why.reason === 'rate_limited' ? 'denied' : 'failed';
    const event = { eventKey: 'auth.sign_in', outcome, reasonCode: why.reason } as const;
    await note({ ...event, ...caller }, caller.requestId);
    return null;
  }

  return Object.freeze<Sessions>({
    async signIn({ email, password }, caller) {
      let why: SignInRefusal | undefined;
      const input = { email, password, clientIp: caller.clientIp };
      const result = await answered(() => auth.signIn(input, (reason) => (why = reason)));
      if (!result.ok) return refused(why, caller);
      // From here on there is a session, and nobody has its cookie: whatever fails, it goes.
      let view: SessionView | null;
      try {
        view = await answered(async () => {
          const session = await personOf(authDb, result.session);
          if (!session) return null;
          const { userId } = session;
          return authDb.withUserTx(userId, async (tx) => {
            await forgetTenants(tx, userId, [...result.endedSessions, ...result.overSessions]);
            const found = await viewOf(tx, session);
            if (!found) return null;
            const [only, ...more] = found.memberships;
            const chosen = more.length === 0 ? only : undefined;
            if (chosen) await chooseTenant(tx, session, chosen);
            const event = { ...caller, userId, outcome: 'succeeded' } as const;
            // Of living ones alone: this event is the trace of somebody else who has the password.
            if (result.endedSessions.length > 0) {
              const why = {
                eventKey: 'auth.session_revoked',
                reasonCode: 'session_limit',
              } as const;
              await recordPlatformAudit(tx, { ...event, ...why });
            }
            await recordPlatformAudit(tx, { ...event, eventKey: 'auth.sign_in' });
            return { ...found, activeMembershipId: chosen?.membershipId ?? null };
          });
        });
      } catch (error) {
        // The first failure is the one to report. A session that stays is nobody's.
        await result.takeBack().catch(() => undefined);
        throw error;
      }
      if (view) {
        const { id: userId } = view.person;
        const takeBack = async () => {
          await result.takeBack();
          await authDb.withUserTx(userId, (tx) =>
            forgetTenants(tx, userId, [result.session.sessionRef]),
          );
        };
        return { setCookies: result.setCookies, view, takeBack };
      }
      // Disabled while they were signing in.
      await answered(() => result.takeBack());
      return refused({ reason: 'user_disabled' }, caller);
    },

    async signOut({ userId, sessionId }, cookie, caller) {
      // First, and whatever becomes of the event: a session that is to end must end.
      const { clearCookies, ended } = await answered(() => auth.signOut(cookie));
      // Not with the event: a row that stays because of it would stay for days.
      try {
        await authDb.withUserTx(userId, (tx) => forgetTenants(tx, userId, [sessionId]));
      } catch (error) {
        failed('clean-up', error, caller.requestId);
      }
      // Of several requests at once one has ended it, and one event says so.
      if (ended) {
        const event = { eventKey: 'auth.sign_out', outcome: 'succeeded' } as const;
        await note({ ...event, reasonCode: 'by_user', ...caller, userId }, caller.requestId);
      }
      return [...clearCookies];
    },

    async view(session) {
      const view = await answered(() =>
        authDb.withUserTx(session.userId, (tx) => viewOf(tx, session)),
      );
      if (!view) throw new AppError('UNAUTHENTICATED');
      return view;
    },

    selectTenant: (session, membershipId, caller) =>
      answered(() =>
        authDb.withUserTx(session.userId, async (tx) => {
          const view = await viewOf(tx, session);
          if (!view) throw new AppError('UNAUTHENTICATED');
          const chosen = view.memberships.find((each) => each.membershipId === membershipId);
          // Somebody else's, an ended one, of a suspended tenant, or none at all: one answer.
          if (!chosen) throw new AppError('NOT_FOUND');
          if (view.activeMembershipId === membershipId) return view;
          await chooseTenant(tx, session, chosen);
          await recordPlatformAudit(tx, {
            ...{ eventKey: 'auth.active_tenant_changed', outcome: 'succeeded' },
            ...{ ...caller, userId: session.userId },
          });
          return { ...view, activeMembershipId: membershipId };
        }),
      ),

    limited: ({ userId }, caller) =>
      note(
        {
          ...{ eventKey: 'auth.requests_limited', outcome: 'denied', reasonCode: 'rate_limited' },
          ...{ ...caller, userId },
        },
        caller.requestId,
      ),
  });
}
