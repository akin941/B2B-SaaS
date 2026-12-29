/**
 * Which tenant a session works in: `app.active_tenant`, one row per session that has chosen. The
 * row is a choice and no permission: whether the person may still work there is asked again by
 * whoever reads it. Everything runs in a transaction for the person whose session it is.
 */
import { MembershipId, TenantId, type UserId } from '@aibos/contracts';
import type { AuthTx } from '@aibos/db/bootstrap';
import { sql, type ColumnType } from 'kysely';
import { accessOf, type AvailableTenant } from './memberships.ts';

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.active_tenant': {
    session_ref: string;
    user_id: string;
    tenant_id: string;
    membership_id: string;
    selected_at: ColumnType<never, never, unknown>;
    expires_at: Date;
  };
};

/** A session of one person. `sessionId` names it and opens nothing (auth-port.ts). */
export interface SessionOf {
  readonly userId: UserId;
  readonly sessionId: string;
  readonly expiresAt: Date;
}

/**
 * The active tenant, if the person has access to it NOW: the choice, the membership, the tenant and
 * the person are read in one statement. That there is no choice, no such tenant, no membership or a
 * suspended tenant is one answer.
 */
export async function findActiveTenant(
  tx: AuthTx,
  { userId, sessionId }: Pick<SessionOf, 'userId' | 'sessionId'>,
): Promise<{ readonly tenantId: TenantId; readonly membershipId: MembershipId } | undefined> {
  const row = await accessOf(tx, userId)
    .innerJoin('app.active_tenant as a', (join) =>
      join
        .onRef('a.membership_id', '=', 'm.id')
        .onRef('a.tenant_id', '=', 'm.tenant_id')
        .onRef('a.user_id', '=', 'm.user_id'),
    )
    .select(['a.tenant_id', 'a.membership_id'])
    .where('a.session_ref', '=', sessionId)
    .where('a.expires_at', '>', sql<Date>`now()`)
    .executeTakeFirst();
  return (
    row && {
      tenantId: TenantId.parse(row.tenant_id),
      membershipId: MembershipId.parse(row.membership_id),
    }
  );
}

/** `tenant` is one that this very transaction has found the person to have access to. */
export async function chooseTenant(
  tx: AuthTx,
  { userId, sessionId, expiresAt }: SessionOf,
  { tenantId, membershipId }: Pick<AvailableTenant, 'tenantId' | 'membershipId'>,
): Promise<void> {
  const chosen = { tenant_id: tenantId, membership_id: membershipId };
  await tx
    .$extendTables<Tables>()
    .insertInto('app.active_tenant')
    .values({ session_ref: sessionId, user_id: userId, ...chosen, expires_at: expiresAt })
    .onConflict((conflict) =>
      conflict.column('session_ref').doUpdateSet({ ...chosen, selected_at: sql`now()` }),
    )
    .execute();
}

/** Removes the choices of these sessions, and every one of the person whose session is over. */
export async function forgetTenants(
  tx: AuthTx,
  userId: UserId,
  sessionIds: readonly string[],
): Promise<void> {
  await tx
    .$extendTables<Tables>()
    .deleteFrom('app.active_tenant')
    .where('user_id', '=', userId)
    .where((eb) =>
      eb.or([
        eb('expires_at', '<=', sql<Date>`now()`),
        ...(sessionIds.length > 0 ? [eb('session_ref', 'in', sessionIds)] : []),
      ]),
    )
    .execute();
}
