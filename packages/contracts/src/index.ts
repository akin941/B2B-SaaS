// Shared schemas and types: context, error codes, event envelope, UI blocks, proposed action view.
export {
  Actor,
  MembershipId,
  newId,
  RequestId,
  ServiceIdentityId,
  TenantContext,
  TenantId,
  UserId,
} from './context.ts';
export { AppError, ErrorBody, ErrorCode, type ErrorParams } from './errors.ts';
export { MAX_ACTION_KEY_CHARS, MAX_PERMISSION_CHARS } from './limits.ts';
export { isSameName, MAX_NAME_CHARS, normalizedName } from './names.ts';
export { ORG_REASONS, type OrgReason } from './org-reasons.ts';
export { ROLE_REASONS, type RoleReason } from './role-reasons.ts';
export {
  defineEvent,
  EventDefinitionError,
  EventEnvelope,
  EventId,
  isDefinedEvent,
  type EventDefinition,
  type PayloadOf,
} from './event.ts';
export { ActiveTenantBody, SessionView, SignedOut, SignInBody, TenantView } from './session.ts';
