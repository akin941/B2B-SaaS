/** Why the tree refuses a change, and what the database's refusals mean. */
import { AppError, type OrgReason } from '@aibos/contracts';

export const refused = (reason: OrgReason): AppError =>
  new AppError('VALIDATION_FAILED', { reason });

/** The constraints of `app.org_node` that a command can run into, each as the service says it. */
const CONSTRAINTS: Readonly<Record<string, OrgReason>> = {
  org_node_sibling_name_key: 'org.name_taken',
  org_node_rank_check: 'org.parent_rank',
  org_node_root_check: 'org.parent_rank',
  org_node_name_check: 'org.name',
  org_node_legal_entity_check: 'org.legal_entity_only',
};

/** The reason for each of the two keys. */
export interface OnArchived {
  readonly child: OrgReason;
  readonly member: OrgReason;
}
/** A node is put under a parent. */
export const PLACING: OnArchived = {
  child: 'org.parent_archived',
  member: 'org.home_node_archived',
};
/** A node is archived while something active is still on it. */
export const ARCHIVING: OnArchived = {
  child: 'org.has_active_children',
  member: 'org.has_active_members',
};

/** A deadlock or a serialization failure; a parent that is not what was read. */
const CONCURRENT = new Set(['40001', '40P01']);

/**
 * The keys that hold "no active node, and no active member, below an archived node". One key refuses
 * from both of its ends, so the command says which of the two it was doing.
 */
const ACTIVE_KEYS = new Set(['org_node_parent_active_fkey', 'membership_home_node_active_fkey']);

/**
 * The database's error as the client is told it; anything else as it is. `onArchived` is what the
 * command means when a key of an active node refuses it.
 */
export function asTreeError(error: unknown, onArchived: OnArchived = PLACING): unknown {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (typeof code !== 'string') return error;
  if (CONCURRENT.has(code)) return new AppError('VERSION_CONFLICT');
  if (typeof constraint !== 'string') return error;
  // The class of integrity constraint violations.
  if (!code.startsWith('23')) return error;
  if (ACTIVE_KEYS.has(constraint)) {
    return refused(
      constraint === 'membership_home_node_active_fkey' ? onArchived.member : onArchived.child,
    );
  }
  if (constraint === 'org_node_parent_fkey') return new AppError('VERSION_CONFLICT');
  return Object.hasOwn(CONSTRAINTS, constraint)
    ? refused(CONSTRAINTS[constraint] as OrgReason)
    : error;
}
