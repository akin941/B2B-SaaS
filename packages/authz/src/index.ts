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
export { assertDeployed } from './deployed.ts';
export { createInterimPolicy } from './interim.ts';
export { isPermissionKey, type PermissionKey } from './permission.ts';
export type {
  PolicyDecision,
  PolicyPort,
  PolicyRequest,
  PolicyResource,
  ServedRoute,
} from './policy.ts';
export { syncCatalogue, type OwnerQueries, type Stored } from './sync.ts';
export { assertCatalogued, type PermissionUses } from './uses.ts';
