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
export { ORG_REASONS, type OrgReason } from './org-reasons.ts';
