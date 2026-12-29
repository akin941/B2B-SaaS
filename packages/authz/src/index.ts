// Permission catalogue; policy port, scope resolution, scope filters and decision explanation.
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
export {
  assertDeployed,
  type Deployed,
  type DeployedModule,
  type DeployedPermission,
} from './deployed.ts';
export { createInterimPolicy } from './interim.ts';
export { isPermissionKey, type PermissionKey } from './permission.ts';
export type {
  PolicyDecision,
  PolicyPort,
  PolicyRequest,
  PolicyResource,
  ServedRoute,
} from './policy.ts';
export {
  planSync,
  syncCatalogue,
  type OwnerQueries,
  type Stored,
  type StoredPermission,
  type SyncPlan,
} from './sync.ts';
export { assertCatalogued, type PermissionUses } from './uses.ts';
