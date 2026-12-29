import { describe, expect, it } from 'vitest';
import { canaryOf, findForeignCanaries } from './canary.js';
import { dateFromNow } from './clock.js';
import { buildTwoTenantFixture, TRAPS } from './generator.js';
import type { FixtureTenant, TwoTenantFixture } from './model.js';

const fixture = buildTwoTenantFixture();
const TODAY = dateFromNow(0);

type Row = Record<string, unknown> & { id: string; tenantId?: string };

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing fixture value');
  return value;
}

const COLLECTIONS = Object.keys(fixture).filter(
  (key) => key !== 'seed' && key !== 'traps',
) as Exclude<keyof TwoTenantFixture, 'seed' | 'traps'>[];

const rowsOf = (data: TwoTenantFixture, collection: (typeof COLLECTIONS)[number]): Row[] =>
  data[collection] as unknown as Row[];

const ofTenant = <T extends { tenantId: string }>(rows: readonly T[], tenant: FixtureTenant): T[] =>
  rows.filter((row) => row.tenantId === tenant.id);

/** Every reference that does not resolve inside the referring record's tenant. */
function brokenReferences(data: TwoTenantFixture): string[] {
  const targets: Record<string, (typeof COLLECTIONS)[number]> = {
    userId: 'users',
    homeNodeId: 'orgNodes',
    owningNodeId: 'orgNodes',
    orgNodeId: 'orgNodes',
    parentId: 'orgNodes',
    roleId: 'roles',
    membershipId: 'memberships',
    ownerMembershipId: 'memberships',
    assigneeMembershipId: 'memberships',
    doneByMembershipId: 'memberships',
    serviceIdentityId: 'serviceIdentities',
    accountId: 'accounts',
    fromAccountId: 'accounts',
    toAccountId: 'accounts',
    typeId: 'relationshipTypes',
    projectId: 'projects',
    checklistId: 'checklists',
  };
  const tenantIds = new Set(data.tenants.map((t) => t.id));
  const broken: string[] = [];
  for (const collection of COLLECTIONS) {
    if (collection === 'tenants' || collection === 'users') continue;
    for (const row of rowsOf(data, collection)) {
      if (!tenantIds.has(row.tenantId ?? '')) broken.push(`${collection}.tenantId`);
      for (const [field, value] of Object.entries(row)) {
        if (field === 'id' || field === 'tenantId' || !field.endsWith('Id') || value === null) {
          continue;
        }
        const target = targets[field];
        const found =
          target !== undefined &&
          rowsOf(data, target).some(
            (t) => t.id === value && (target === 'users' || t.tenantId === row.tenantId),
          );
        if (!found) broken.push(`${collection}.${field}`);
      }
    }
  }
  return broken;
}

describe('determinism', () => {
  it('builds deeply equal data from the same seed', () => {
    expect(buildTwoTenantFixture()).toEqual(fixture);
    expect(buildTwoTenantFixture({ seed: 'x' })).toEqual(buildTwoTenantFixture({ seed: 'x' }));
  });

  it('changes every id, and nothing but ids, with another seed', () => {
    const other = buildTwoTenantFixture({ seed: 'another-seed' });
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g;
    const ids = (data: TwoTenantFixture) => new Set(JSON.stringify(data).match(uuid));
    const shape = (data: TwoTenantFixture) =>
      JSON.stringify({ ...data, seed: '' }).replace(uuid, 'id');

    expect([...ids(other)].filter((id) => ids(fixture).has(id))).toEqual([]);
    expect(shape(other)).toBe(shape(fixture));
  });

  it('is deeply frozen', () => {
    const unfrozen = (value: unknown): boolean =>
      typeof value === 'object' &&
      value !== null &&
      (!Object.isFrozen(value) || Object.values(value).some(unfrozen));
    expect(unfrozen(fixture)).toBe(false);
    expect(unfrozen(TRAPS)).toBe(false);
  });

  it('has globally unique ids', () => {
    const ids = COLLECTIONS.flatMap((c) => rowsOf(fixture, c).map((row) => row.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('referential integrity', () => {
  it('resolves every reference inside the same tenant', () => {
    expect(brokenReferences(fixture)).toEqual([]);
  });

  it('detects a cross-tenant and a dangling reference', () => {
    const copy = structuredClone(fixture);
    const corrupt = (row: object, patch: object) => Object.assign(row, patch);
    corrupt(must(copy.tasks[0]), { projectId: must(fixture.projects.at(-1)).id });
    corrupt(must(copy.contacts[0]), { accountId: 'missing' });
    expect(brokenReferences(copy)).toEqual(['contacts.accountId', 'tasks.projectId']);
  });
});

describe.each(fixture.tenants)('content of $key', (tenant) => {
  const nodes = ofTenant(fixture.orgNodes, tenant);
  const memberships = ofTenant(fixture.memberships, tenant);
  const accounts = ofTenant(fixture.accounts, tenant);
  const projects = ofTenant(fixture.projects, tenant);
  const tasks = ofTenant(fixture.tasks, tenant);

  it('has an organization tree with all four levels in order', () => {
    const parentType = { branch: 'legal_entity', department: 'branch', team: 'department' };
    for (const node of nodes) {
      if (node.type === 'legal_entity') expect(node.parentId).toBeNull();
      else expect(nodes.find((n) => n.id === node.parentId)?.type).toBe(parentType[node.type]);
    }
    expect(nodes.filter((n) => n.type === 'legal_entity')).toHaveLength(1);
    expect(nodes.filter((n) => n.type === 'branch').length).toBeGreaterThanOrEqual(2);
    expect(nodes.filter((n) => n.type === 'team').length).toBeGreaterThanOrEqual(2);
  });

  it('has three role profiles and one assignment bound to a subtree', () => {
    const roles = ofTenant(fixture.roles, tenant);
    const assignments = ofTenant(fixture.roleAssignments, tenant);
    expect(roles.map((r) => r.key)).toEqual(['manager', 'specialist', 'assistant']);
    expect(new Set(assignments.map((a) => a.roleId))).toEqual(new Set(roles.map((r) => r.id)));
    const bound = assignments.filter((a) => a.orgNodeId !== null);
    expect(bound).toHaveLength(1);
    expect(nodes.find((n) => n.id === bound[0]?.orgNodeId)?.type).toBe('branch');
  });

  it('has an autonomous identity and a delegated agent with accountable members', () => {
    const identities = ofTenant(fixture.serviceIdentities, tenant);
    expect(identities.map((i) => i.kind)).toEqual(['autonomous', 'delegated']);
    for (const identity of identities) {
      expect(memberships.find((m) => m.id === identity.ownerMembershipId)?.status).toBe('active');
    }
    const [delegation] = ofTenant(fixture.delegations, tenant);
    expect(delegation?.serviceIdentityId).toBe(identities[1]?.id);
    // A delegation never exceeds the delegator's own permissions.
    const roleIds = ofTenant(fixture.roleAssignments, tenant)
      .filter((a) => a.membershipId === delegation?.membershipId)
      .map((a) => a.roleId);
    const held = fixture.roles
      .filter((r) => roleIds.includes(r.id))
      .flatMap((r) => r.grants.map((g) => g.permissionKey));
    expect(held).toEqual(expect.arrayContaining([...(delegation?.permissionSubset ?? [])]));
  });

  it('has accounts with typed multi-level relationships and no hierarchy cycle', () => {
    expect(accounts.length).toBeGreaterThanOrEqual(8);
    expect(ofTenant(fixture.contacts, tenant).length).toBeGreaterThan(0);
    const types = ofTenant(fixture.relationshipTypes, tenant);
    expect(types.map((t) => t.hierarchical)).toEqual([true, false]);
    const links = ofTenant(fixture.accountRelationships, tenant);
    expect(new Set(links.map((l) => l.typeId))).toEqual(new Set(types.map((t) => t.id)));

    const hierarchy = links.filter((l) => l.typeId === types[0]?.id);
    const depth = (id: string, seen: string[] = []): number => {
      expect(seen).not.toContain(id);
      const below = hierarchy.filter((l) => l.fromAccountId === id);
      return Math.max(0, ...below.map((l) => 1 + depth(l.toAccountId, [...seen, id])));
    };
    expect(Math.max(...accounts.map((a) => depth(a.id)))).toBeGreaterThanOrEqual(2);
  });

  it('has 10 projects across all states and tasks of every kind', () => {
    expect(projects).toHaveLength(10);
    expect(new Set(projects.map((p) => p.status))).toEqual(
      new Set(['draft', 'active', 'in_review', 'closed']),
    );
    expect(tasks.length).toBeGreaterThanOrEqual(40);
    const kinds = {
      overdue: tasks.some((t) => t.dueDate < TODAY && t.status !== 'done'),
      dueToday: tasks.some((t) => t.dueDate === TODAY),
      dueLater: tasks.some((t) => t.dueDate > TODAY),
      doneLate: tasks.some((t) => (t.completedAt?.slice(0, 10) ?? '') > t.dueDate),
      unassigned: tasks.some((t) => t.assigneeMembershipId === null),
      noProject: tasks.some((t) => t.projectId === null),
    };
    expect(Object.entries(kinds).filter(([, present]) => !present)).toEqual([]);
    for (const task of tasks) expect(task.completedAt !== null).toBe(task.status === 'done');
  });

  it('assigns work to active members only and stamps teams or departments', () => {
    const active = new Set(memberships.filter((m) => m.status === 'active').map((m) => m.id));
    for (const task of tasks) {
      if (task.assigneeMembershipId !== null) expect(active).toContain(task.assigneeMembershipId);
    }
    for (const record of [...accounts, ...projects, ...tasks]) {
      expect(active).toContain(record.ownerMembershipId);
      expect(['team', 'department']).toContain(
        nodes.find((n) => n.id === record.owningNodeId)?.type,
      );
    }
  });

  it('has a checklist with done and open items', () => {
    const items = ofTenant(fixture.checklistItems, tenant);
    for (const checklist of ofTenant(fixture.checklists, tenant)) {
      const own = items.filter((i) => i.checklistId === checklist.id);
      expect(own.some((i) => i.doneAt !== null)).toBe(true);
      expect(own.some((i) => i.doneAt === null)).toBe(true);
    }
  });

  it('carries its canary in every entity type with free text, and no foreign one', () => {
    const marker = canaryOf(tenant.key);
    const withoutFreeText = [
      'memberships',
      'roleAssignments',
      'delegations',
      'accountRelationships',
      'projectMembers',
    ];
    const userIds = new Set(memberships.map((m) => m.userId));
    for (const collection of COLLECTIONS) {
      const rows = rowsOf(fixture, collection).filter((row) =>
        collection === 'tenants'
          ? row.id === tenant.id
          : collection === 'users'
            ? userIds.has(row.id)
            : row.tenantId === tenant.id,
      );
      const text = JSON.stringify(rows);
      expect(text.includes(marker), collection).toBe(!withoutFreeText.includes(collection));
      expect(findForeignCanaries(text, tenant.key), collection).toEqual([]);
    }
  });
});

// The two interface languages, which the database holds a tenant to (`tenant_locale_check`).
describe('tenant locales', () => {
  it('are among the two the database accepts', () => {
    expect(fixture.tenants.filter(({ locale }) => !['tr', 'en'].includes(locale))).toEqual([]);
  });
});

describe('cross-tenant users', () => {
  const membershipsOf = (email: string) => {
    const user = fixture.users.find((u) => u.email === email);
    expect(user, email).toBeDefined();
    return fixture.memberships.filter((m) => m.userId === user?.id);
  };

  it('has one user in both tenants, one only inactive, one without membership', () => {
    const shared = membershipsOf('shared@example.org');
    expect(new Set(shared.map((m) => m.tenantId)).size).toBe(2);
    expect(shared.map((m) => m.status)).toEqual(['active', 'active']);
    expect(membershipsOf('inactive@example.org').map((m) => m.status)).toEqual(['inactive']);
    expect(membershipsOf('unaffiliated@example.org')).toEqual([]);
  });

  it('gives a user at most one membership per tenant', () => {
    const pairs = fixture.memberships.map((m) => `${m.tenantId}/${m.userId}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });
});

describe('fictional data guard', () => {
  const reservedEmail = /@([a-z0-9-]+\.)*(example|example\.(com|net|org))$/;
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(strings)
        : [];
  const emails = strings(fixture).filter((s) => s.includes('@'));
  const taxNumbers = [...fixture.orgNodes, ...fixture.accounts].flatMap((r) => r.taxNumber ?? []);
  // Turkish tax numbers are 10 digits (11 for persons): anything else fails the format.
  const validTaxFormat = /^\d{9,11}$/;

  it('uses reserved e-mail domains only', () => {
    expect(emails.length).toBeGreaterThan(20);
    expect(emails.filter((email) => !reservedEmail.test(email))).toEqual([]);
    expect(reservedEmail.test('someone@gmail.com')).toBe(false);
    expect(reservedEmail.test('someone@notexample.com')).toBe(false);
  });

  it('uses tax numbers that fail the format', () => {
    expect(taxNumbers.length).toBeGreaterThan(16);
    expect(taxNumbers.filter((n) => validTaxFormat.test(n) || !n.startsWith('INVALID'))).toEqual(
      [],
    );
    expect(validTaxFormat.test('1234567890')).toBe(true);
  });

  it('uses phone numbers in the unassigned +00 range', () => {
    for (const contact of fixture.contacts) expect(contact.phone).toMatch(/^\+00 000 000 \d{4,}$/);
  });
});

describe('TRAPS', () => {
  const byId = new Map(
    COLLECTIONS.flatMap((c) => rowsOf(fixture, c).map((row) => [row.id, row] as const)),
  );
  const rows = (name: string): Row[] => {
    const trap = TRAPS.find((t) => t.name === name);
    expect(trap, name).toBeDefined();
    return (trap?.ids ?? []).map((id) => {
      const row = byId.get(id);
      expect(row, `${name}: ${id}`).toBeDefined();
      return must(row);
    });
  };
  const [acme, borea] = fixture.tenants.map((t) => t.id);
  const tenantRows = (name: string, tenantId: string | undefined) =>
    rows(name).filter((r) => r.tenantId === tenantId);
  const names = (list: Row[]) => list.map((r) => r['name'] as string);
  const skeleton = (value: string) =>
    value.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i');

  const checks: Record<string, () => void> = {
    'near-identical-account-names': () => {
      nearIdentical('near-identical-account-names');
    },
    'near-identical-contact-names': () => {
      nearIdentical('near-identical-contact-names');
    },
    'identical-project-numbers': () => {
      const numbers = (tenantId: string | undefined) =>
        tenantRows('identical-project-numbers', tenantId).map((r) => r['number']);
      expect(numbers(acme)).toHaveLength(10);
      expect(new Set(numbers(acme)).size).toBe(10);
      expect(numbers(borea)).toEqual(numbers(acme));
    },
    'turkish-i-variants': () => {
      for (const tenantId of [acme, borea]) {
        const [upper, plain, dotless] = names(tenantRows('turkish-i-variants', tenantId));
        expect(new Set([upper, plain, dotless]).size).toBe(3);
        // Naive folding merges them; Turkish folding keeps them apart.
        expect(must(upper).toLowerCase()).toBe(must(plain).toLowerCase());
        expect(must(upper).toLocaleLowerCase('tr-TR')).not.toBe(
          must(plain).toLocaleLowerCase('tr-TR'),
        );
        expect(must(dotless).toUpperCase()).toBe(must(plain).toUpperCase());
        expect(must(dotless).toLocaleUpperCase('tr-TR')).not.toBe(
          must(plain).toLocaleUpperCase('tr-TR'),
        );
      }
    },
    'turkish-diacritics': () => {
      const all = names(rows('turkish-diacritics')).join(' ').toLocaleLowerCase('tr-TR');
      for (const letter of 'şğüöç') expect(all).toContain(letter);
    },
    'mixed-language-text': () => {
      for (const row of rows('mixed-language-text')) {
        const text = row['description'] as string;
        expect(text).toMatch(/[çğışöü]|Not:/);
        expect(text).toMatch(/\b(please|the|with)\b/);
      }
    },
    'closed-project-with-overdue-tasks': () => {
      for (const tenantId of [acme, borea]) {
        const [project, ...tasks] = tenantRows('closed-project-with-overdue-tasks', tenantId);
        expect(project?.['status']).toBe('closed');
        expect(tasks.length).toBeGreaterThan(0);
        for (const task of tasks) {
          expect(task['projectId']).toBe(project?.id);
          expect(task['status']).not.toBe('done');
          expect((task['dueDate'] as string) < TODAY).toBe(true);
        }
      }
    },
    'task-due-today': () => {
      expect(rows('task-due-today').map((r) => r.tenantId)).toEqual([acme, borea]);
      for (const task of rows('task-due-today')) {
        expect(task['dueDate']).toBe(TODAY);
        expect(task['status']).not.toBe('done');
      }
    },
  };

  /** The n-th record of one tenant differs from the n-th of the other, but only by marks. */
  function nearIdentical(name: string): void {
    const left = names(tenantRows(name, acme));
    const right = names(tenantRows(name, borea));
    expect(left.length).toBeGreaterThan(0);
    expect(right.map(skeleton)).toEqual(left.map(skeleton));
    left.forEach((value, i) => {
      expect(right[i]).not.toBe(value);
    });
  }

  it('lists exactly the traps that are checked here', () => {
    expect(TRAPS.map((t) => t.name).sort()).toEqual(Object.keys(checks).sort());
  });

  it.each(Object.keys(checks))('really exists in the data: %s', (name) => {
    must(checks[name])();
  });
});
