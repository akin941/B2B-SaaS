/** All that a member holds: what the policy engine (A2-03) reads once per request. */
import type { MembershipId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import type { PermissionKey } from './permission.ts';
import type { Scope } from './catalogue.ts';
import type { HeldGrant } from './reach.ts';

export interface MemberGrant extends HeldGrant {
  readonly assignmentId: string;
  readonly roleId: string;
}

/**
 * One statement. A row for each grant of each assignment of the member; none for a member who is
 * inactive or external, for an assignment on an archived node, or for a removed permission or a
 * scope that the permission declares no longer.
 * Entitlement of the module, the subtree of a node and the meaning of a scope are the reader's.
 */
export const memberGrantsQuery = (membershipId: MembershipId) => sql<{
  assignment_id: string;
  role_id: string;
  org_node_id: string | null;
  permission_key: PermissionKey;
  scope: Scope;
}>`
  SELECT a.id AS assignment_id, a.role_id, a.org_node_id, g.permission_key, g.scope
  FROM app.role_assignment AS a
  JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
  JOIN app.role_grant AS g ON g.tenant_id = a.tenant_id AND g.role_id = a.role_id
  JOIN app.permission AS p ON p.key = g.permission_key
  LEFT JOIN app.org_node AS n ON n.tenant_id = a.tenant_id AND n.id = a.org_node_id
  WHERE a.membership_id = ${membershipId}
    AND m.status = 'active' AND m.type = 'internal'
    AND p.removed_at IS NULL AND g.scope = ANY (p.scopes)
    AND (a.org_node_id IS NULL OR n.status = 'active')`;

/** In the caller's transaction; decides nothing. */
export async function memberGrants(
  tx: TenantTx,
  membershipId: MembershipId,
): Promise<MemberGrant[]> {
  const { rows } = await memberGrantsQuery(membershipId).execute(tx);
  return rows.map((row) => ({
    assignmentId: row.assignment_id,
    roleId: row.role_id,
    orgNodeId: row.org_node_id,
    permission: row.permission_key,
    scope: row.scope,
  }));
}
