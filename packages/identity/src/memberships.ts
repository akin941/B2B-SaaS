/** Which person belongs to which tenant: `app.membership`. */
import { diffFields, recordAudit } from '@aibos/audit';
import { asOwnerRuleError } from '@aibos/authz';
import {
  AppError,
  MembershipId,
  newId,
  TenantId,
  UserId,
  type OrgReason,
  type TenantContext,
} from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import type { AuthDb, AuthTx } from '@aibos/db/bootstrap';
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
  /** Written by active-tenant.ts. */
  'app.active_tenant': {
    session_ref: string;
    user_id: string;
    tenant_id: string;
    membership_id: string;
    expires_at: Date;
  };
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
export const listMembershipsForUser = (db: AuthDb, userId: UserId): Promise<AvailableTenant[]> =>
  db.withUserTx(userId, (tx) => availableTenants(tx, userId));

/** What "has access now" means, in one place: every question about it begins here. */
export const accessOf = (tx: AuthTx, userId: UserId) =>
  tx
    .$extendTables<PreLoginTables>()
    .selectFrom('app.membership as m')
    .innerJoin('app.tenant as t', 't.id', 'm.tenant_id')
    .innerJoin('app.app_user as u', 'u.id', 'm.user_id')
    // The policy says the same. This is what the query means, that is what protects it.
    .where('m.user_id', '=', userId)
    .where('m.type', '=', 'internal')
    .where('m.status', '=', 'active')
    .where('t.status', '=', 'active')
    .where('u.status', '=', 'active');

/** The same in a transaction for this very person. */
export async function availableTenants(tx: AuthTx, userId: UserId): Promise<AvailableTenant[]> {
  const rows = await accessOf(tx, userId)
    .select(['m.id as membership_id', 't.id as tenant_id', 't.slug', 't.name'])
    .orderBy('t.slug')
    .execute();
  return rows.map(({ membership_id, tenant_id, slug, name }) => ({
    membershipId: MembershipId.parse(membership_id),
    tenantId: TenantId.parse(tenant_id),
    slug,
    name,
  }));
}

/** Every field that a change of a membership can touch: ids and a status, nothing personal. */
const AUDITED = { userId: 'normal', status: 'normal' } as const;

/**
 * The event of a change, in its transaction: neither is there without the other. `ctx` is the
 * very object that `tx` was opened with.
 */
const record = (
  tx: TenantTx,
  ctx: TenantContext,
  action: 'create' | 'set_status',
  { id }: Membership,
  before: object | null,
  after: object,
): Promise<void> =>
  recordAudit(tx, ctx, {
    ...{ actionKey: `membership.${action}`, actionVersion: 1, outcome: 'succeeded' },
    ...{ resourceType: 'membership', resourceId: id },
    fieldChanges: diffFields(before, after, AUDITED),
  });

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
  ctx: TenantContext,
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
  const membership = toMembership(row);
  const { status } = membership;
  await record(tx, ctx, 'create', membership, null, { userId, status });
  return membership;
}

/**
 * @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`, or the roles of
 * the tenant are changing while an owner is deactivated; NOT_FOUND; CONFLICT `role.last_owner` for
 * the last active member who holds the owner role for the whole tenant
 */
export async function setMembershipStatus(
  tx: TenantTx,
  ctx: TenantContext,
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
    // What it was, of the very row that this statement changed (PostgreSQL 18).
    .returning([...COLUMNS, sql<MembershipStatus>`old.status`.as('before')])
    .executeTakeFirst()
    .catch((error: unknown) => {
      // The database alone holds the owner rule (packages/authz/migrations).
      const owner = asOwnerRuleError(error);
      if (owner) throw owner;
      // The database alone holds it: an active member is at home on an active node, or on none.
      if (brokenReference(error) !== 'membership_home_node_active_fkey') throw error;
      const reason: OrgReason = 'org.home_node_archived';
      throw new AppError('VALIDATION_FAILED', { reason });
    });
  if (row) {
    const membership = toMembership(row);
    await record(tx, ctx, 'set_status', membership, { status: row.before }, { status });
    return membership;
  }
  const found = await memberships
    .selectFrom('app.membership')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  throw new AppError(found ? 'VERSION_CONFLICT' : 'NOT_FOUND');
}
