// Permission catalogue, roles and their assignment; policy port, scope resolution, scope filters and
// decision explanation.
export {
  CatalogueError,
  catalogueOf,
  CORE_MODULES,
  definePermissions,
  SCOPES,
  type ActionDeclaration,
  type Catalogue,
  type Effect,
  type EntityDeclaration,
  type ModuleDeclaration,
  type ModuleKind,
  type Permission,
  type Scope,
} from './catalogue.ts';
export { assignRole, AssignmentView, revokeRole } from './assignments.ts';
export { assertDeployed } from './deployed.ts';
export { asOwnerRuleError, type RoleReason } from './errors.ts';
export { createInterimPolicy } from './interim.ts';
export { memberGrants, memberGrantsQuery, type MemberGrant } from './member-grants.ts';
export { parsedInput, type Operation } from './operation.ts';
export { isPermissionKey, type PermissionKey } from './permission.ts';
export { authzPermissions } from './permissions.ts';
export type {
  PolicyDecision,
  PolicyPort,
  PolicyRequest,
  PolicyResource,
  ServedRoute,
} from './policy.ts';
export {
  OWNER_PRESET,
  presetByKey,
  presetOffer,
  SYSTEM_PRESETS,
  type Grant,
  type Preset,
  type PresetOffer,
} from './presets.ts';
export { exceedingGrants, type HeldGrant } from './reach.ts';
export {
  archiveRole,
  createPresetRoles,
  createRole,
  renameRole,
  RoleView,
  setRoleGrants,
  takePresetGrants,
} from './roles.ts';
export { syncCatalogue, type OwnerQueries, type Stored } from './sync.ts';
export { assertCatalogued, type PermissionUses } from './uses.ts';
