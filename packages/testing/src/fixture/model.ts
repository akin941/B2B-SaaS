// Test types with the neutral names of the domain model. Not part of `packages/contracts`.
import type { Trap } from './traps.js';

export type TenantKey = 'acme_demo' | 'borea_demo';
export type RoleKey = 'manager' | 'specialist' | 'assistant';
export type Scope = 'own' | 'team' | 'department' | 'organization';
export type OrgNodeType = 'legal_entity' | 'branch' | 'department' | 'team';
export type ProjectStatus = 'draft' | 'active' | 'in_review' | 'closed';
export type TaskStatus = 'todo' | 'in_progress' | 'done';

interface TenantOwned {
  readonly id: string;
  readonly tenantId: string;
}

/** Ownership stamp of a scoped record. `owningNodeId` is a team or department node. */
interface Scoped extends TenantOwned {
  readonly ownerMembershipId: string;
  readonly owningNodeId: string;
}

export interface FixtureTenant {
  readonly id: string;
  readonly key: TenantKey;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly locale: string;
  readonly baseCurrency: string;
  readonly status: 'active';
}

/** Global identity: belongs to no tenant. */
export interface FixtureUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly note: string;
  readonly status: 'active';
}

export interface FixtureMembership extends TenantOwned {
  readonly userId: string;
  readonly type: 'internal';
  readonly homeNodeId: string;
  readonly status: 'active' | 'inactive';
}

export interface FixtureOrgNode extends TenantOwned {
  readonly type: OrgNodeType;
  readonly parentId: string | null;
  readonly name: string;
  readonly description: string;
  /** Only legal entities have one. */
  readonly taxNumber: string | null;
}

export interface FixtureGrant {
  readonly permissionKey: string;
  readonly scope: Scope;
}

export interface FixtureRole extends TenantOwned {
  readonly key: RoleKey;
  readonly name: string;
  readonly description: string;
  readonly grants: readonly FixtureGrant[];
}

export interface FixtureRoleAssignment extends TenantOwned {
  readonly membershipId: string;
  readonly roleId: string;
  /** When set, the role applies only inside this subtree. */
  readonly orgNodeId: string | null;
}

export interface FixtureServiceIdentity extends TenantOwned {
  readonly kind: 'autonomous' | 'delegated';
  readonly name: string;
  readonly description: string;
  /** The accountable human. */
  readonly ownerMembershipId: string;
  readonly status: 'active';
  /** Own grants of an autonomous identity; a delegated one gets its rights from a delegation. */
  readonly grants: readonly FixtureGrant[];
}

export interface FixtureDelegation extends TenantOwned {
  readonly membershipId: string;
  readonly serviceIdentityId: string;
  readonly permissionSubset: readonly string[];
  readonly expiresAt: string;
}

export interface FixtureAccount extends Scoped {
  readonly name: string;
  readonly taxNumber: string;
  readonly status: 'active';
  readonly note: string;
}

export interface FixtureRelationshipType extends TenantOwned {
  readonly key: string;
  readonly name: string;
  readonly inverseName: string;
  readonly description: string;
  readonly hierarchical: boolean;
}

export interface FixtureAccountRelationship extends TenantOwned {
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly typeId: string;
  readonly validFrom: string;
  readonly validTo: string | null;
}

export interface FixtureContact extends TenantOwned {
  readonly accountId: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly note: string;
}

export interface FixtureProject extends Scoped {
  readonly accountId: string | null;
  /** Human-readable number, unique within a tenant only. */
  readonly number: string;
  readonly name: string;
  readonly description: string;
  readonly status: ProjectStatus;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly dueDate: string;
}

export interface FixtureProjectMember extends TenantOwned {
  readonly projectId: string;
  readonly membershipId: string;
  readonly projectRole: 'lead' | 'member';
}

export interface FixtureTask extends Scoped {
  readonly projectId: string | null;
  readonly title: string;
  readonly description: string;
  readonly assigneeMembershipId: string | null;
  readonly dueDate: string;
  readonly status: TaskStatus;
  readonly completedAt: string | null;
}

export interface FixtureChecklist extends TenantOwned {
  readonly projectId: string;
  readonly title: string;
  readonly description: string;
}

export interface FixtureChecklistItem extends TenantOwned {
  readonly checklistId: string;
  readonly title: string;
  readonly note: string;
  readonly doneByMembershipId: string | null;
  readonly doneAt: string | null;
}

export interface TwoTenantFixture {
  readonly seed: string;
  readonly tenants: readonly FixtureTenant[];
  readonly users: readonly FixtureUser[];
  readonly memberships: readonly FixtureMembership[];
  readonly orgNodes: readonly FixtureOrgNode[];
  readonly roles: readonly FixtureRole[];
  readonly roleAssignments: readonly FixtureRoleAssignment[];
  readonly serviceIdentities: readonly FixtureServiceIdentity[];
  readonly delegations: readonly FixtureDelegation[];
  readonly accounts: readonly FixtureAccount[];
  readonly relationshipTypes: readonly FixtureRelationshipType[];
  readonly accountRelationships: readonly FixtureAccountRelationship[];
  readonly contacts: readonly FixtureContact[];
  readonly projects: readonly FixtureProject[];
  readonly projectMembers: readonly FixtureProjectMember[];
  readonly tasks: readonly FixtureTask[];
  readonly checklists: readonly FixtureChecklist[];
  readonly checklistItems: readonly FixtureChecklistItem[];
  readonly traps: readonly Trap[];
}
