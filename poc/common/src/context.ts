// Actors of the PoC world. A context says who acts and for which tenant, and nothing else: what
// that person may do is read from the seeded rows.
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { fixtureId, type FixtureGrant, type RoleKey } from '@aibos/testing';
import type { PocTables } from './tables.js';
import type { PocWorld } from './world.js';

/** `<tenant key>/<member key>`, for example `acme_demo/specialist` or `borea_demo/shared`. */
export type PocUserKey = `${string}/${string}`;

export interface RoleProfile {
  readonly key: RoleKey;
  readonly grants: readonly FixtureGrant[];
  /** When set, the role applies only inside this subtree. */
  readonly orgNodeId: string | null;
}

/**
 * A context for a fixture user with an active membership in that tenant, checked in the database.
 * It belongs to the present `world.db`: take a new one after `reset()`.
 */
export async function pocContext(world: PocWorld, userKey: PocUserKey): Promise<TenantContext> {
  const [tenantKey, member] = userKey.split('/');
  const tenant = world.fixture.tenants.find((t) => t.key === tenantKey);
  if (tenant === undefined || member === undefined) throw new Error(`Unknown user: ${userKey}`);
  const membershipId = fixtureId(world.fixture.seed, `${tenant.key}/membership/${member}`);
  const { db } = world;
  const probe = issueTenantContext(db, {
    tenantId: tenant.id,
    actor: { type: 'system', name: 'poc-actors' },
    requestId: newId(),
  });
  const membership = await db.withTenantTx(probe, (tx) =>
    tx
      .$extendTables<PocTables>()
      .selectFrom('poc.membership')
      .select(['user_id', 'status'])
      .where('id', '=', membershipId)
      .executeTakeFirst(),
  );
  if (membership?.status !== 'active') throw new Error(`No active membership: ${userKey}`);
  return issueTenantContext(db, {
    tenantId: tenant.id,
    actor: { type: 'human', userId: membership.user_id, membershipId },
    requestId: newId(),
  });
}

/** The roles of the person acting in `context`, as the rows of the tenant say now. */
export async function roleProfiles(
  tx: TenantTx,
  context: TenantContext,
): Promise<readonly RoleProfile[]> {
  if (context.actor.type !== 'human') throw new Error('Only a person has role profiles here');
  const rows = await tx
    .$extendTables<PocTables>()
    .selectFrom('poc.role_assignment')
    .innerJoin('poc.role_profile', (join) =>
      join
        .onRef('poc.role_profile.tenant_id', '=', 'poc.role_assignment.tenant_id')
        .onRef('poc.role_profile.id', '=', 'poc.role_assignment.role_id'),
    )
    .select(['poc.role_profile.key', 'poc.role_profile.grants', 'poc.role_assignment.org_node_id'])
    .where('poc.role_assignment.membership_id', '=', context.actor.membershipId)
    .orderBy('poc.role_profile.key')
    .execute();
  return rows.map((row) => ({
    key: row.key as RoleKey,
    grants: row.grants as readonly FixtureGrant[],
    orgNodeId: row.org_node_id,
  }));
}
