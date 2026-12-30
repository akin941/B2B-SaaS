/**
 * Why a change of the roles of a tenant, or of who holds them, is refused: `params.reason` of a
 * `VALIDATION_FAILED` or a `CONFLICT`. The web application translates them.
 */

/** The closed list. */
export const ROLE_REASONS = [
  'role.name',
  /** An active role has this name, compared as the organization tree compares. */
  'role.name_taken',
  'role.archived',
  /** An assigned role is not archived. */
  'role.assigned',
  /** A preset role is copied, not edited. */
  'role.preset_fixed',
  'role.not_preset',
  /**
   * Not in the catalogue, removed, or not with that scope. `params.permission` names the grant where
   * the command found it, not where a constraint of the database refused it (two paths).
   */
  'role.grant',
  /** A tenant keeps an active member who holds the owner preset for all of it. */
  'role.last_owner',
  'role.already_assigned',
  'role.member_inactive',
  /** An external member holds no internal role. */
  'role.member_external',
  'role.node_archived',
] as const;
export type RoleReason = (typeof ROLE_REASONS)[number];
