/**
 * The one list of what declares permissions, until the module registry discovers them (ADR-0017,
 * A3-01). `api` mode holds its routes to it, and `sync-catalogue` writes it into the database.
 */
import {
  archiveRole,
  assignRole,
  authzPermissions,
  catalogueOf,
  createRole,
  definePermissions,
  renameRole,
  revokeRole,
  setRoleGrants,
  takePresetGrants,
  type ModuleDeclaration,
} from '@aibos/authz';
import {
  archiveNode,
  createNode,
  moveNode,
  organizationPermissions,
  readTree,
  renameNode,
} from '@aibos/organization';
import { platformPermissions } from '@aibos/platform';

export const DECLARATIONS: readonly ModuleDeclaration[] = [
  platformPermissions,
  organizationPermissions,
  authzPermissions,
  // Core, and without a permission yet: each declares in its own package from its first one on.
  definePermissions({ module: 'identity', entities: [] }),
  definePermissions({ module: 'audit', entities: [] }),
];

export const CATALOGUE = catalogueOf(DECLARATIONS);

/**
 * Every command and query of the packages that the server imports (catalogue.test.ts); each names a
 * permission of the catalogue. Whether it is one or the other it does not say, so the effect of its
 * permission is held to its route alone: A3-01's `defineAction` has to say it.
 *
 * The scan sees what the main entry of a package exports directly: not an operation inside an
 * exported list or object, and not one of a subpath (`@aibos/identity/better-auth`). Routes are held
 * to the catalogue in any case; A3-01 replaces the scan.
 */
export const OPERATIONS = [
  ...[readTree, createNode, renameNode, moveNode, archiveNode],
  ...[createRole, renameRole, setRoleGrants, archiveRole, takePresetGrants],
  ...[assignRole, revokeRole],
] as const;

/**
 * The tenant tables that no entity declares, each with why. Every other one is named by exactly one
 * (catalogue-start.db.test.ts): a new table is declared, or it is argued for here.
 */
export const UNDECLARED_TABLES: Readonly<Record<string, string>> = {
  'app.active_tenant': 'a choice of a person, made before there is a tenant; only app_auth has it',
  'app.role_grant': 'a part of a role: who may read or change it is said by authz.role',
  'app.audit_event': 'the audit trail; who reads it gets a permission with the task that shows it',
  'app.processed_event': 'the marker of the queue: no person reads or writes it',
  'app.membership': 'no permission yet: member management declares it with its first route',
  'app.entitlement': "no permission: the application reads it, the operator's command writes it",
  'app.module_state': 'no permission yet: who switches a module is decided with A2-03',
};
