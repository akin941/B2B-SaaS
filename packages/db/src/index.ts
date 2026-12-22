// Database access, tenant transaction entry point, migration runner and role assertion.
export {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  RuntimeRoleError,
  type RoleCheckClient,
  type RoleViolation,
  type RoleViolationProperty,
} from './role-assert.ts';
