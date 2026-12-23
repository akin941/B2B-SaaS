// Who may do what, on which records. The role of a person is read from the rows for every call;
// what a role may do is the static table below (profile x permission x scope). A missing entry is
// a refusal. Scopes as in docs/data/DOMAIN_MODEL.md "Kapsam çözümü".
import type { TenantTx } from '@aibos/db';
import type { RoleKey, Scope } from '@aibos/testing';
import type { ToolTables } from './tables.js';

export type Permission =
  | 'crm.account.read'
  | 'work.project.read'
  | 'work.project.update_status'
  | 'work.task.read'
  | 'work.task.create'
  | 'work.task.assign'
  | 'work.document_request.read'
  | 'work.document.read'
  | 'comms.reminder.send';

/**
 * The grants of the seeded role rows, plus the permissions the fixture does not name. `department`
 * is there because the seeded specialist reads accounts with it.
 */
export const PERMISSIONS: Readonly<Record<RoleKey, Partial<Record<Permission, Scope>>>> = {
  manager: {
    'crm.account.read': 'organization',
    'work.project.read': 'organization',
    'work.project.update_status': 'organization',
    'work.task.read': 'organization',
    'work.task.create': 'organization',
    'work.task.assign': 'organization',
    'work.document_request.read': 'organization',
    'work.document.read': 'organization',
    'comms.reminder.send': 'organization',
  },
  specialist: {
    'crm.account.read': 'department',
    'work.project.read': 'team',
    'work.task.read': 'team',
    'work.task.create': 'team',
    'work.document_request.read': 'team',
    'work.document.read': 'team',
    'comms.reminder.send': 'team',
  },
  assistant: {
    'work.project.read': 'own',
    'work.task.read': 'own',
    'work.document_request.read': 'own',
    'work.document.read': 'own',
  },
};

/** The ownership stamp of a record. */
export interface Stamp {
  readonly owner_membership_id: string;
  readonly owning_node_id: string;
}

export interface Member {
  readonly membershipId: string;
  readonly homeNodeId: string;
}

export interface Access extends Member {
  has(permission: Permission): boolean;
  /** Whether the permission reaches this record. */
  reaches(permission: Permission, record: Stamp): boolean;
}

/**
 * The access of an active member, read in `tx`; `null` where there is none. With `lock` the rows
 * that give it cannot change before the transaction ends.
 */
export async function loadAccess(
  tx: TenantTx,
  membershipId: string,
  lock = false,
): Promise<Access | null> {
  const poc = tx.$extendTables<ToolTables>();
  const memberQuery = poc
    .selectFrom('poc.membership')
    .select(['home_node_id', 'status'])
    .where('id', '=', membershipId);
  const member = await (lock ? memberQuery.forShare() : memberQuery).executeTakeFirst();
  if (member?.status !== 'active') return null;

  const roleQuery = poc
    .selectFrom('poc.role_assignment')
    .innerJoin('poc.role_profile', (join) =>
      join
        .onRef('poc.role_profile.tenant_id', '=', 'poc.role_assignment.tenant_id')
        .onRef('poc.role_profile.id', '=', 'poc.role_assignment.role_id'),
    )
    .select(['poc.role_profile.key', 'poc.role_assignment.org_node_id'])
    .where('poc.role_assignment.membership_id', '=', membershipId);
  const assignments = await (lock ? roleQuery.forShare() : roleQuery).execute();
  // The tree decides the scopes: with `lock` it cannot be rearranged before the end either.
  const nodeQuery = poc.selectFrom('poc.org_node').select(['id', 'parent_id', 'type']);
  const nodes = new Map(
    (await (lock ? nodeQuery.forShare() : nodeQuery).execute()).map((node) => [node.id, node]),
  );

  const within = (nodeId: string, root: string): boolean => {
    let current = nodes.get(nodeId);
    for (let steps = 0; current !== undefined && steps <= nodes.size; steps++) {
      if (current.id === root) return true;
      current = current.parent_id === null ? undefined : nodes.get(current.parent_id);
    }
    return false;
  };
  const departmentOf = (nodeId: string): string | undefined => {
    let current = nodes.get(nodeId);
    for (let steps = 0; current !== undefined && steps <= nodes.size; steps++) {
      if (current.type === 'department') return current.id;
      current = current.parent_id === null ? undefined : nodes.get(current.parent_id);
    }
    return undefined;
  };
  const department = departmentOf(member.home_node_id);

  const grants = (permission: Permission) =>
    assignments.flatMap((assignment) => {
      const profile = Object.hasOwn(PERMISSIONS, assignment.key)
        ? PERMISSIONS[assignment.key as RoleKey]
        : undefined;
      const scope = profile?.[permission];
      return scope === undefined ? [] : [{ scope, subtree: assignment.org_node_id }];
    });

  const inScope: Record<Scope, (record: Stamp) => boolean> = {
    own: (record) => record.owner_membership_id === membershipId,
    team: (record) => record.owning_node_id === member.home_node_id,
    department: (record) => department !== undefined && within(record.owning_node_id, department),
    organization: () => true,
  };

  return {
    membershipId,
    homeNodeId: member.home_node_id,
    has: (permission) => grants(permission).length > 0,
    reaches: (permission, record) =>
      grants(permission).some(
        ({ scope, subtree }) =>
          inScope[scope](record) && (subtree === null || within(record.owning_node_id, subtree)),
      ),
  };
}
