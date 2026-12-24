/** Limits that two packages must agree on. */

/**
 * The longest permission name. A route may not ask for a longer one than the audit can record as
 * the reason of a denial.
 */
export const MAX_PERMISSION_CHARS = 100;

/** The longest id of a route or of a command: the audit records it as the action of an event. */
export const MAX_ACTION_KEY_CHARS = 200;
