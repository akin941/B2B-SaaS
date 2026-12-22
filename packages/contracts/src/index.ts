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
export { AppError, ErrorCode, type ErrorParams } from './errors.ts';
