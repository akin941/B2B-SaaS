/** A node and everything below it: what a role on that node will reach (A2). */
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import { RANK } from './node.ts';

/** The ranks increase along every edge, so no valid tree is deeper than this below any node. */
const MAX_DEPTH = Object.keys(RANK).length - 1;

/**
 * The ids of the node and of all below it, archived ones too: the node first, then level by level.
 * Empty for a node that the tenant of `tx` does not have.
 *
 * @throws Error where the stored tree is deeper than a valid one can be
 */
export async function getSubtreeIds(tx: TenantTx, nodeId: string): Promise<string[]> {
  // Row-level security keeps both parts of the statement to the tenant of `tx`.
  const { rows } = await sql<{ id: string; depth: number }>`
    WITH RECURSIVE subtree (id, depth) AS (
      SELECT id, 0 FROM app.org_node WHERE id = ${nodeId}
      UNION ALL
      SELECT child.id, subtree.depth + 1
      FROM app.org_node AS child
      JOIN subtree ON child.parent_id = subtree.id
      WHERE subtree.depth <= ${MAX_DEPTH}
    )
    SELECT id, depth FROM subtree ORDER BY depth, id`.execute(tx);
  // One level further than a tree can go, so that a broken one is seen and not cut.
  if (rows.some(({ depth }) => depth > MAX_DEPTH)) {
    throw new Error('The organization tree is deeper than its ranks allow');
  }
  return rows.map(({ id }) => id);
}
