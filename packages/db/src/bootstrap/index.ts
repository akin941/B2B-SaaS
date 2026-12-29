/**
 * What only trusted code may use: whoever can issue a context can act as any tenant. The boundary
 * rule `db-bootstrap-restricted` says who that is.
 */
export { longestAttemptMs, type AttemptLimits } from '../gate/attempt.ts';
export { createAuthDb, type AuthDb } from '../gate/auth-db.ts';
export { DbCheckError, type DbCheck } from '../gate/checks.ts';
export { issueTenantContext, type TenantContextInput } from '../gate/context.ts';
export { TIMEOUT_MS as POOL_WAIT_MS } from '../gate/connections.ts';
export type { StoredCatalogue } from '../gate/catalogue.ts';
export { createDb, readStoredCatalogue } from '../gate/db.ts';
export { DbConfigError, type DbConfig } from '../gate/runner.ts';
export type { AuthTx } from '../gate/transaction.ts';
export {
  createQueueDatabase,
  type QueueDatabase,
  type QueueDatabaseConfig,
} from '../queue-database.ts';
export {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  RuntimeRoleError,
  type RoleCheckClient,
  type RoleViolation,
  type RoleViolationProperty,
} from '../role-assert.ts';
