/** A node as a command and a query give it out, and the ranks that order the tree. */
import { z } from 'zod';
import type { OrgNodeType } from './tables.ts';

export const NODE_TYPES = ['legal_entity', 'branch', 'department', 'team'] as const;

/** A parent's rank is strictly lower than its child's; a level may be skipped. */
export const RANK: Readonly<Record<OrgNodeType, number>> = {
  legal_entity: 0,
  branch: 1,
  department: 2,
  team: 3,
};

export const NodeView = z.strictObject({
  id: z.uuid(),
  type: z.enum(NODE_TYPES),
  /** `null` for a legal entity. */
  parentId: z.uuid().nullable(),
  name: z.string(),
  status: z.enum(['active', 'archived']),
  version: z.int().positive(),
});
export type NodeView = z.infer<typeof NodeView>;
