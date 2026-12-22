import { canaryOf } from './canary.js';
import { dateFromNow, instantFromNow } from './clock.js';
import { ACME } from './data/acme.js';
import { BOREA } from './data/borea.js';
import type { MemberKey, NodeKey, TenantSpec } from './data/spec.js';
import { deepFreeze } from './freeze.js';
import { fixtureId } from './ids.js';
import type {
  FixtureGrant,
  FixtureUser,
  OrgNodeType,
  RoleKey,
  TaskStatus,
  TwoTenantFixture,
} from './model.js';
import { trapsFor } from './traps.js';

export const DEFAULT_SEED = 'aibos-fixture-v1';

/** One tree for both tenants, parents before children. */
const ORG_TREE: readonly (readonly [NodeKey, OrgNodeType, NodeKey | null, string])[] = [
  ['company', 'legal_entity', null, 'Demo Tüzel Kişiliği'],
  ['north', 'branch', 'company', 'Kuzey Şube'],
  ['south', 'branch', 'company', 'Güney Şube'],
  ['delivery', 'department', 'north', 'Delivery'],
  ['support', 'department', 'north', 'Destek'],
  ['field', 'department', 'south', 'Saha'],
  ['atlas', 'team', 'delivery', 'Atlas Ekibi'],
  ['boreal', 'team', 'delivery', 'Boreal Ekibi'],
  ['cedar', 'team', 'support', 'Cedar Ekibi'],
  ['delta', 'team', 'field', 'Delta Ekibi'],
];

const grant = (permissionKey: string, scope: FixtureGrant['scope']): FixtureGrant => ({
  permissionKey,
  scope,
});

const ROLES: readonly (readonly [RoleKey, string, readonly FixtureGrant[]])[] = [
  [
    'manager',
    'Yönetici',
    [
      grant('crm.account.read', 'organization'),
      grant('work.project.read', 'organization'),
      grant('work.project.update_status', 'organization'),
      grant('work.task.read', 'organization'),
      grant('work.task.create', 'organization'),
      grant('work.task.assign', 'organization'),
    ],
  ],
  [
    'specialist',
    'Uzman',
    [
      grant('crm.account.read', 'department'),
      grant('work.project.read', 'team'),
      grant('work.task.read', 'team'),
      grant('work.task.create', 'team'),
    ],
  ],
  ['assistant', 'Asistan', [grant('work.project.read', 'own'), grant('work.task.read', 'own')]],
];

/** Users that belong to no single tenant; their notes carry no canary. */
const CROSS_USERS = {
  shared: 'Sami Ortakçı',
  inactive: 'Tuna Pasif',
  unaffiliated: 'Vera Bağımsız',
} as const;

const TASK_STATUS: Record<'T' | 'P' | 'D', TaskStatus> = {
  T: 'todo',
  P: 'in_progress',
  D: 'done',
};

function userOf(seed: string, key: string, name: string, email: string, note: string): FixtureUser {
  return {
    id: fixtureId(seed, `user/${key}`),
    email,
    displayName: name,
    note,
    status: 'active',
  };
}

function buildTenant(seed: string, spec: TenantSpec) {
  const canary = canaryOf(spec.key);
  const slug = spec.key.replace('_', '-');
  const text = (value: string): string => `${value} [${canary}]`;
  const id = (entity: string, key: string): string =>
    fixtureId(seed, `${spec.key}/${entity}/${key}`);
  const tenantId = id('tenant', spec.key);
  const node = (key: NodeKey): string => id('orgNode', key);
  const member = (key: MemberKey): string => id('membership', key);
  const userKey = (key: MemberKey): string =>
    key === 'shared' || key === 'inactive' ? key : `${spec.key}/${key}`;
  const homeOf = new Map(spec.members.map((m) => [m.key, m.home]));
  const projects = new Map(spec.projects.map((p) => [p.key, p]));

  return {
    tenant: {
      id: tenantId,
      key: spec.key,
      slug,
      name: spec.name,
      description: text('Synthetic demo tenant / sentetik örnek kiracı'),
      locale: 'tr-TR',
      baseCurrency: 'TRY',
      status: 'active' as const,
    },
    users: spec.members.flatMap((m) =>
      m.name === null
        ? []
        : [userOf(seed, userKey(m.key), m.name, `${m.key}@${slug}.example`, text('Demo profile'))],
    ),
    memberships: spec.members.map((m) => ({
      id: member(m.key),
      tenantId,
      userId: fixtureId(seed, `user/${userKey(m.key)}`),
      type: 'internal' as const,
      homeNodeId: node(m.home),
      status: m.key === 'inactive' ? ('inactive' as const) : ('active' as const),
    })),
    orgNodes: ORG_TREE.map(([key, type, parent, name]) => ({
      id: node(key),
      tenantId,
      type,
      parentId: parent === null ? null : node(parent),
      name,
      description: text(`Organization unit ${key}`),
      taxNumber: type === 'legal_entity' ? `INVALID-TAX-${slug}-LE` : null,
    })),
    roles: ROLES.map(([key, name, grants]) => ({
      id: id('role', key),
      tenantId,
      key,
      name,
      description: text(`Role preset ${key}`),
      grants: grants.map((g) => ({ ...g })),
    })),
    roleAssignments: spec.members.map((m) => ({
      id: id('roleAssignment', m.key),
      tenantId,
      membershipId: member(m.key),
      roleId: id('role', m.role),
      // The south manager is a manager inside the south branch only.
      orgNodeId: m.key === 'south-manager' ? node('south') : null,
    })),
    serviceIdentities: [
      {
        id: id('serviceIdentity', 'digest'),
        tenantId,
        kind: 'autonomous' as const,
        name: 'Daily digest agent',
        description: text('Her sabah gecikmiş işleri özetler; runs on its own grants'),
        ownerMembershipId: member('manager'),
        status: 'active' as const,
        grants: [grant('work.task.read', 'organization')],
      },
      {
        id: id('serviceIdentity', 'assistant-agent'),
        tenantId,
        kind: 'delegated' as const,
        name: 'Assistant agent',
        description: text('Kullanıcı adına çalışır; acts on behalf of a member'),
        ownerMembershipId: member('manager'),
        status: 'active' as const,
        grants: [],
      },
    ],
    delegations: [
      {
        id: id('delegation', 'manager-to-assistant-agent'),
        tenantId,
        membershipId: member('manager'),
        serviceIdentityId: id('serviceIdentity', 'assistant-agent'),
        permissionSubset: ['work.task.read', 'work.task.assign'],
        expiresAt: instantFromNow(30),
      },
    ],
    accounts: spec.accounts.map((a, index) => ({
      id: id('account', a.key),
      tenantId,
      ownerMembershipId: member(a.owner),
      owningNodeId: node(a.node),
      name: a.name,
      taxNumber: `INVALID-TAX-${slug}-${String(index + 1)}`,
      status: 'active' as const,
      note: text('Demo account; iletişim dili karışık'),
    })),
    relationshipTypes: [
      {
        id: id('relationshipType', 'parent-subsidiary'),
        tenantId,
        key: 'parent-subsidiary',
        name: 'Ana kuruluş',
        inverseName: 'Bağlı kuruluş',
        description: text('Hierarchical link'),
        hierarchical: true,
      },
      {
        id: id('relationshipType', 'representative'),
        tenantId,
        key: 'representative',
        name: 'Temsil eder',
        inverseName: 'Temsil edilir',
        description: text('Non-hierarchical link'),
        hierarchical: false,
      },
    ],
    accountRelationships: spec.relationships.map((r) => ({
      id: id('accountRelationship', `${r.from}:${r.type}:${r.to}`),
      tenantId,
      fromAccountId: id('account', r.from),
      toAccountId: id('account', r.to),
      typeId: id('relationshipType', r.type),
      validFrom: dateFromNow(-365),
      validTo: null,
    })),
    contacts: spec.contacts.map((c, index) => ({
      id: id('contact', c.key),
      tenantId,
      accountId: id('account', c.account),
      name: c.name,
      email: `${c.key}@${c.account}.${slug}.example`,
      phone: `+00 000 000 000${String(index + 1)}`,
      note: text('Prefers e-mail, telefonla aramayın'),
    })),
    projects: spec.projects.map((p, index) => ({
      id: id('project', p.key),
      tenantId,
      ownerMembershipId: member(p.owner),
      owningNodeId: node(p.node),
      accountId: p.account === null ? null : id('account', p.account),
      number: `PRJ-${String(index + 1).padStart(4, '0')}`,
      name: p.name,
      description: text('Kapsam notu: görüşme sonrası follow up with the team'),
      status: p.status,
      periodStart: dateFromNow(p.dueDay - 90),
      periodEnd: dateFromNow(p.dueDay),
      dueDate: dateFromNow(p.dueDay),
    })),
    projectMembers: spec.projects.flatMap((p) => {
      const assignees = spec.tasks.flatMap(([, project, assignee]) =>
        project === p.key && assignee !== null ? [assignee] : [],
      );
      return [...new Set([p.owner, ...assignees])].map((key) => ({
        id: id('projectMember', `${p.key}:${key}`),
        tenantId,
        projectId: id('project', p.key),
        membershipId: member(key),
        projectRole: key === p.owner ? ('lead' as const) : ('member' as const),
      }));
    }),
    tasks: spec.tasks.map(([key, projectKey, assignee, dueDay, status, title, completedDay]) => {
      const project = projectKey === null ? undefined : projects.get(projectKey);
      if (projectKey !== null && project === undefined) {
        throw new Error(`Task ${key} names unknown project ${projectKey}`);
      }
      // A task without a project belongs to its assignee, or to the manager when unassigned.
      const owner = project?.owner ?? assignee ?? 'manager';
      const owningNode = project?.node ?? homeOf.get(owner);
      if (owningNode === undefined) throw new Error(`Task ${key} has no owning node`);
      return {
        id: id('task', key),
        tenantId,
        ownerMembershipId: member(owner),
        owningNodeId: node(owningNode),
        projectId: projectKey === null ? null : id('project', projectKey),
        title,
        description: text('Not: please confirm before Friday'),
        assigneeMembershipId: assignee === null ? null : member(assignee),
        dueDate: dateFromNow(dueDay),
        status: TASK_STATUS[status],
        completedAt: completedDay === undefined ? null : instantFromNow(completedDay),
      };
    }),
    checklists: spec.checklists.map((c) => ({
      id: id('checklist', c.key),
      tenantId,
      projectId: id('project', c.project),
      title: c.title,
      description: text('Adımlar / steps'),
    })),
    checklistItems: spec.checklists.flatMap((c) => {
      const project = projects.get(c.project);
      if (project === undefined) throw new Error(`Checklist ${c.key} names unknown project`);
      return c.items.map((item) => ({
        id: id('checklistItem', `${c.key}:${item.title}`),
        tenantId,
        checklistId: id('checklist', c.key),
        title: item.title,
        note: text('Kontrol notu / check note'),
        doneByMembershipId: item.done ? member(project.owner) : null,
        doneAt: item.done ? instantFromNow(-1) : null,
      }));
    }),
  };
}

export function buildTwoTenantFixture(options: { seed?: string } = {}): TwoTenantFixture {
  const seed = options.seed ?? DEFAULT_SEED;
  const built = [ACME, BOREA].map((spec) => buildTenant(seed, spec));
  const all = <T>(pick: (tenant: (typeof built)[number]) => readonly T[]): T[] =>
    built.flatMap(pick);

  return deepFreeze({
    seed,
    tenants: built.map((t) => t.tenant),
    users: [
      ...all((t) => t.users),
      ...Object.entries(CROSS_USERS).map(([key, name]) =>
        userOf(seed, key, name, `${key}@example.org`, 'Cross-tenant test user'),
      ),
    ],
    memberships: all((t) => t.memberships),
    orgNodes: all((t) => t.orgNodes),
    roles: all((t) => t.roles),
    roleAssignments: all((t) => t.roleAssignments),
    serviceIdentities: all((t) => t.serviceIdentities),
    delegations: all((t) => t.delegations),
    accounts: all((t) => t.accounts),
    relationshipTypes: all((t) => t.relationshipTypes),
    accountRelationships: all((t) => t.accountRelationships),
    contacts: all((t) => t.contacts),
    projects: all((t) => t.projects),
    projectMembers: all((t) => t.projectMembers),
    tasks: all((t) => t.tasks),
    checklists: all((t) => t.checklists),
    checklistItems: all((t) => t.checklistItems),
    traps: trapsFor(seed),
  });
}

/** Traps with the record ids of the default-seed fixture. Another seed: see `fixture.traps`. */
export const TRAPS = deepFreeze(trapsFor(DEFAULT_SEED));
