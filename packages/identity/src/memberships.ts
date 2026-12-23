/** Which person belongs to which tenant: `app.membership`. */
import { AppError, MembershipId, newId, TenantId, UserId, type OrgReason } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import type { AuthDb } from '@aibos/db/bootstrap';
import { sql } from 'kysely';
import { brokenReference } from './errors.ts';

/** What a new membership refers to, by the foreign key that says it is not there. */
const REFERENCES: Readonly<Record<string, string>> = {
  membership_user_fkey: 'userId',
  membership_tenant_fkey: 'tenantId',
};

export type MembershipStatus = 'active' | 'inactive';

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.membership': {
    tenant_id: string;
    id: string;
    user_id: string;
    type: 'internal' | 'external';
    status: MembershipStatus;
    version: number;
    updated_at: Date;
  };
};
/** What the pre-login role reads beside it; the first belongs to packages/platform. */
type PreLoginTables = Tables & {
  'app.tenant': { id: string; slug: string; name: string; status: 'active' | 'suspended' };
  'app.app_user': { id: string; status: 'active' | 'disabled' };
};

export interface Membership {
  readonly id: MembershipId;
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly status: MembershipStatus;
  readonly version: number;
}

/** A tenant a person may work in. */
export interface AvailableTenant {
  readonly membershipId: MembershipId;
  readonly tenantId: TenantId;
  readonly slug: string;
  readonly name: string;
}

const COLUMNS = ['id', 'tenant_id', 'user_id', 'status', 'version'] as const;
type Row = Pick<Tables['app.membership'], (typeof COLUMNS)[number]>;

const toMembership = ({ id, tenant_id, user_id, status, version }: Row): Membership => ({
  id: MembershipId.parse(id),
  tenantId: TenantId.parse(tenant_id),
  userId: UserId.parse(user_id),
  status,
  version,
});

/**
 * The tenants a person has access to now: their active memberships of active tenants, and none if
 * the person is disabled. A membership of type `external` gives no access yet.
 */
export async function listMembershipsForUser(
  db: AuthDb,
  userId: UserId,
): Promise<AvailableTenant[]> {
  const rows = await db.withUserTx(userId, (tx) =>
    tx
      .$extendTables<PreLoginTables>()
      .selectFrom('app.membership as m')
      .innerJoin('app.tenant as t', 't.id', 'm.tenant_id')
      .innerJoin('app.app_user as u', 'u.id', 'm.user_id')
      .select(['m.id as membership_id', 't.id as tenant_id', 't.slug', 't.name'])
      // The policy says the same. This is what the query means, that is what protects it.
      .where('m.user_id', '=', userId)
      .where('m.type', '=', 'internal')
      .where('m.status', '=', 'active')
      .where('t.status', '=', 'active')
      .where('u.status', '=', 'active')
      .orderBy('t.slug')
      .execute(),
  );
  return rows.map(({ membership_id, tenant_id, slug, name }) => ({
    membershipId: MembershipId.parse(membership_id),
    tenantId: TenantId.parse(tenant_id),
    slug,
    name,
  }));
}

/**
 * Makes a person an internal member of the tenant of `tx`. `tenantId` is that of the context: the
 * database refuses any other.
 *
 * @throws AppError CONFLICT where the person has a membership here, active or not; NOT_FOUND where
 * there is no such person or tenant, after which the transaction cannot go on. So it tells whether a
 * person with that id exists (ADR-0025)
 */
export async function createMembership(
  tx: TenantTx,
  { tenantId, userId }: { readonly tenantId: TenantId; readonly userId: UserId },
): Promise<Membership> {
  const row = await tx
    .$extendTables<Tables>()
    .insertInto('app.membership')
    .values({
      tenant_id: tenantId,
      id: newId(),
      user_id: userId,
      type: 'internal',
      status: 'active',
      version: 1,
      updated_at: sql`now()`,
    })
    .onConflict((conflict) => conflict.columns(['tenant_id', 'user_id']).doNothing())
    .returning(COLUMNS)
    .executeTakeFirst()
    .catch((error: unknown) => {
      const field = REFERENCES[String(brokenReference(error))];
      throw field === undefined ? error : new AppError('NOT_FOUND', { field });
    });
  if (!row) throw new AppError('CONFLICT', { field: 'userId' });
  return toMembership(row);
}

/** @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`; NOT_FOUND */
export async function setMembershipStatus(
  tx: TenantTx,
  id: MembershipId,
  expectedVersion: number,
  status: MembershipStatus,
): Promise<Membership> {
  const memberships = tx.$extendTables<Tables>();
  const row = await memberships
    .updateTable('app.membership')
    .set((eb) => ({ status, version: eb('version', '+', 1), updated_at: sql`now()` }))
    .where('id', '=', id)
    .where('version', '=', expectedVersion)
    .returning(COLUMNS)
    .executeTakeFirst()
    .catch((error: unknown) => {
      // The database alone holds it: an active member is at home on an active node, or on none.
      if (brokenReference(error) !== 'membership_home_node_active_fkey') throw error;
      const reason: OrgReason = 'org.home_node_archived';
      throw new AppError('VALIDATION_FAILED', { reason });
    });
  if (row) return toMembership(row);
  const found = await memberships
    .selectFrom('app.membership')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  throw new AppError(found ? 'VERSION_CONFLICT' : 'NOT_FOUND');
}
