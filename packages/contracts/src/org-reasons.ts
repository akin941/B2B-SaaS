/**
 * Why a change of the organization tree, or of who is at home in it, is refused. The web
 * application translates them.
 */

/** The closed list of `params.reason` of such a `VALIDATION_FAILED`. */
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
  /** A membership cannot be active while its home node is archived. */
  'org.home_node_archived',
  'org.name',
  /** An active sibling has this name, compared without regard to case. */
  'org.name_taken',
  /** A tax number or a country on a node that is no legal entity. */
  'org.legal_entity_only',
  'org.tax_number',
  'org.country',
] as const;
export type OrgReason = (typeof ORG_REASONS)[number];
