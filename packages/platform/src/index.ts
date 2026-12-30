// Tenants, entitlements and module state.
export { platformPermissions } from './permissions.ts';
export {
  getCurrentTenant,
  provisionTenant,
  type NewTenant,
  type Tenant,
  type TenantStatus,
} from './tenants.ts';
export {
  disableModule,
  enableModule,
  usableModules,
  type Entitlement,
  type ModuleState,
  type ModuleStateValue,
  type ModuleSwitch,
} from './modules.ts';
export {
  EntitlementConflict,
  setEntitlement,
  type EntitlementChange,
  type NewEntitlement,
  type OperatorQueries,
} from './operator.ts';
