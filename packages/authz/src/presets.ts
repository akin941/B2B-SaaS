/**
 * The system presets: roles that every tenant has, declared here. A tenant's copy is made once, at
 * provisioning or by the synchronisation of a deploy, and never changed by either of them: what a
 * newer version adds is offered (`presetOffer`) and applied only when somebody asks
 * (`takePresetGrants`). A preset is not edited; it can be copied.
 */
import { SCOPES, type Scope } from './catalogue.ts';
import type { PermissionKey } from './permission.ts';

export interface Grant {
  readonly permission: PermissionKey;
  readonly scope: Scope;
}

export interface Preset {
  readonly key: string;
  /** As stored; a user interface translates it by the key. */
  readonly name: string;
  readonly description: string;
  readonly grants: readonly Grant[];
}

/** The preset that every tenant with an owner keeps at least one holder of (the database too). */
export const OWNER_PRESET = 'owner';

const everywhere = (...permissions: PermissionKey[]): readonly Grant[] =>
  permissions.map((permission) => ({ permission, scope: 'organization' }));

/**
 * Lists, not "everything": a permission that a module adds reaches a preset by a line here, which a
 * review sees. apps/server holds every entry to the catalogue.
 */
export const SYSTEM_PRESETS: readonly Preset[] = [
  {
    key: OWNER_PRESET,
    name: 'Owner',
    description: 'Manages the organization, its roles and who holds them',
    grants: everywhere(
      'platform.tenant.read',
      'organization.node.read',
      'organization.node.manage',
      'authz.role.read',
      'authz.role.manage',
      'authz.assignment.read',
      'authz.assignment.manage',
    ),
  },
  {
    key: 'manager',
    name: 'Manager',
    description: 'Manages the organization tree and reads roles and who holds them',
    grants: everywhere(
      'platform.tenant.read',
      'organization.node.read',
      'organization.node.manage',
      'authz.role.read',
      'authz.assignment.read',
    ),
  },
  {
    key: 'member',
    name: 'Member',
    description: 'Reads the organization',
    grants: everywhere('platform.tenant.read', 'organization.node.read'),
  },
];

export const presetByKey = (
  key: string,
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Preset | undefined => presets.find((preset) => preset.key === key);

export const scopeRank = (scope: Scope): number => SCOPES.indexOf(scope);

export interface PresetOffer {
  /** Of the preset of this version, not held or held less far. */
  readonly added: readonly Grant[];
  /** Held, and no longer of the preset, or further than it says now. */
  readonly removed: readonly Grant[];
}

/** What taking over the preset of this version would change of a role that holds `held`. */
export function presetOffer(preset: Preset, held: readonly Grant[]): PresetOffer {
  const scopes = new Map(held.map(({ permission, scope }) => [permission, scope]));
  const declared = new Map(preset.grants.map(({ permission, scope }) => [permission, scope]));
  return {
    added: preset.grants.filter(({ permission, scope }) => {
      const now = scopes.get(permission);
      return now === undefined || scopeRank(now) < scopeRank(scope);
    }),
    removed: held.filter(({ permission, scope }) => {
      const next = declared.get(permission);
      return next === undefined || scopeRank(next) < scopeRank(scope);
    }),
  };
}
