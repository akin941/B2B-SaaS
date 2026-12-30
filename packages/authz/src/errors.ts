/** Why a change of roles is refused, and what the database's refusals mean. */
import { AppError, type ErrorParams, type RoleReason } from '@aibos/contracts';

export const refused = (reason: RoleReason, more: ErrorParams = {}): AppError =>
  new AppError('VALIDATION_FAILED', { reason, ...more });

/** A deadlock or a serialization failure. */
const CONCURRENT = new Set(['40001', '40P01']);

/**
 * What the two constraints of the owner rule mean, for whoever changes a membership or an
 * assignment; `undefined` for any other error.
 */
export function asOwnerRuleError(error: unknown): AppError | undefined {
  const { constraint } = (error ?? {}) as { constraint?: unknown };
  if (constraint === 'tenant_last_owner') {
    return new AppError('CONFLICT', { reason: 'role.last_owner' });
  }
  return constraint === 'tenant_owner_busy' ? new AppError('VERSION_CONFLICT') : undefined;
}

/** `assigned`: what the key between an assignment and its active role means for this command. */
export function asRoleError(
  error: unknown,
  assigned: 'role.assigned' | 'role.archived' = 'role.archived',
): unknown {
  const owner = asOwnerRuleError(error);
  if (owner) return owner;
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (typeof code !== 'string') return error;
  if (CONCURRENT.has(code)) return new AppError('VERSION_CONFLICT');
  if (constraint === 'role_active_name_key') return refused('role.name_taken');
  if (constraint === 'role_assignment_once_key') {
    return new AppError('CONFLICT', { reason: 'role.already_assigned' });
  }
  if (constraint === 'role_assignment_active_role_fkey') return refused(assigned);
  if (constraint === 'role_grant_permission_check') return refused('role.grant');
  if (constraint === 'role_grant_permission_fkey') return refused('role.grant');
  return error;
}
