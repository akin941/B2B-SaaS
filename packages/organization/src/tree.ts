/** The organization tree of a tenant: `app.org_node`. Changing it is a task of its own. */
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import type { OrganizationTables, OrgNodeStatus, OrgNodeType } from './tables.ts';

export interface OrgNode {
  readonly id: string;
  readonly type: OrgNodeType;
  readonly name: string;
  readonly status: OrgNodeStatus;
  /** `null` for a legal entity, which is the root of its subtree. */
  readonly parentId: string | null;
  /** Legal entities only. */
  readonly taxNumber: string | null;
  readonly country: string | null;
  readonly version: number;
}

/**
 * Every node of the tenant of `tx`, archived ones too: by rank (legal entities first), then by name
 * as Turkish orders it, then by id.
 */
export async function getOrgTree(tx: TenantTx): Promise<OrgNode[]> {
  // No condition: row-level security shows a tenant its own nodes and no other.
  const rows = await tx
    .$extendTables<OrganizationTables>()
    .selectFrom('app.org_node')
    .select(['id', 'type', 'name', 'status', 'parent_id', 'tax_number', 'country', 'version'])
    .orderBy(
      sql`CASE type WHEN 'legal_entity' THEN 0 WHEN 'branch' THEN 1 WHEN 'department' THEN 2 ELSE 3 END`,
    )
    .orderBy(sql`name COLLATE "tr-x-icu"`)
    .orderBy('id')
    .execute();
  return rows.map(({ parent_id, tax_number, ...row }) => ({
    ...row,
    parentId: parent_id,
    taxNumber: tax_number,
  }));
}
