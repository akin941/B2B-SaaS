/** Why the tree refuses a change, and what the database's refusals mean. */
import { AppError } from '@aibos/contracts';

/** The closed list of `params.reason` of a `VALIDATION_FAILED`; the web app translates them. */
export const ORG_REASONS = [
  /** The parent's type does not rank above the node's. */
  'org.parent_rank',
  /** Only a legal entity is at the top. */
  'org.parent_required',
  /** A legal entity is never moved under a node, and stays at the top. */
  'org.root_fixed',
  'org.parent_archived',
  'org.node_archived',
  'org.has_active_children',
  'org.has_active_members',
  'org.name',
  /** An active sibling has this name, compared without regard to case. */
  'org.name_taken',
  /** A tax number or a country on a node that is no legal entity. */
  'org.legal_entity_only',
  'org.tax_number',
  'org.country',
] as const;
export type OrgReason = (typeof ORG_REASONS)[number];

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

/** A deadlock or a serialization failure; a parent that is not what was read. */
const CONCURRENT = new Set(['40001', '40P01']);

/** The database's error as the client is told it; anything else as it is. */
export function asTreeError(error: unknown): unknown {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (typeof code !== 'string') return error;
  if (CONCURRENT.has(code)) return new AppError('VERSION_CONFLICT');
  if (typeof constraint !== 'string') return error;
  // The class of integrity constraint violations.
  if (!code.startsWith('23')) return error;
  if (constraint === 'org_node_parent_fkey') return new AppError('VERSION_CONFLICT');
  return Object.hasOwn(CONSTRAINTS, constraint)
    ? refused(CONSTRAINTS[constraint] as OrgReason)
    : error;
}
