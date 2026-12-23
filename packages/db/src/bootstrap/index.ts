/**
 * What only trusted code may use: whoever can issue a context can act as any tenant. The boundary
 * rule `db-bootstrap-restricted` says who that is.
 */
export { DbCheckError, type DbCheck } from '../gate/checks.ts';
export { issueTenantContext, type TenantContextInput } from '../gate/context.ts';
export { TIMEOUT_MS as POOL_WAIT_MS } from '../gate/connections.ts';
export { createDb, DbConfigError, type DbConfig } from '../gate/db.ts';
export {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  RuntimeRoleError,
  type RoleCheckClient,
  type RoleViolation,
  type RoleViolationProperty,
} from '../role-assert.ts';
