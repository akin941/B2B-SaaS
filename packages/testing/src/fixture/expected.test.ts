import { describe, expect, it } from 'vitest';
import { dateFromNow } from './clock.js';
import { EXPECTED, type ExpectedFacts } from './expected.js';
import { buildTwoTenantFixture } from './generator.js';
import type { FixtureTask, FixtureTenant, TwoTenantFixture } from './model.js';

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing fixture value');
  return value;
}

/** Independent recomputation from the raw records, deliberately with plain loops. */
function recompute(data: TwoTenantFixture, tenant: FixtureTenant): ExpectedFacts {
  const today = dateFromNow(0);
  const emailOf = (membershipId: string): string => {
    const userId = data.memberships.find((m) => m.id === membershipId)?.userId;
    return data.users.find((u) => u.id === userId)?.email ?? 'unknown';
  };

  let overdueTasks = 0;
  const perAssignee: Record<string, number> = {};
  for (const task of data.tasks) {
    if (task.tenantId !== tenant.id || task.status === 'done' || !(task.dueDate < today)) continue;
    overdueTasks += 1;
    const who =
      task.assigneeMembershipId === null ? 'unassigned' : emailOf(task.assigneeMembershipId);
    perAssignee[who] = (perAssignee[who] ?? 0) + 1;
  }

  const openPerAccount: Record<string, number> = {};
  for (const account of data.accounts) {
    if (account.tenantId !== tenant.id) continue;
    for (const project of data.projects) {
      if (project.accountId !== account.id || project.status === 'closed') continue;
      openPerAccount[account.name] = (openPerAccount[account.name] ?? 0) + 1;
    }
  }

  const completion: Record<string, { done: number; total: number; ratio: number }> = {};
  for (const checklist of data.checklists) {
    if (checklist.tenantId !== tenant.id) continue;
    let done = 0;
    let total = 0;
    for (const item of data.checklistItems) {
      if (item.checklistId !== checklist.id) continue;
      total += 1;
      if (item.doneAt !== null) done += 1;
    }
    completion[checklist.title] = { done, total, ratio: done / total };
  }

  const memberEmail = `specialist@${tenant.slug}.example`;
  const member = must(
    data.memberships.find((m) => m.tenantId === tenant.id && emailOf(m.id) === memberEmail),
  );
  const node = (id: string | null) => data.orgNodes.find((n) => n.id === id);
  let department = node(member.homeNodeId);
  while (department !== undefined && department.type !== 'department') {
    department = node(department.parentId);
  }
  const inDepartment = (nodeId: string): boolean => {
    for (let current = node(nodeId); current !== undefined; current = node(current.parentId)) {
      if (current.id === department?.id) return true;
    }
    return false;
  };
  const counts = { own: 0, team: 0, department: 0, organization: 0 };
  for (const project of data.projects) {
    if (project.tenantId !== tenant.id) continue;
    counts.organization += 1;
    if (inDepartment(project.owningNodeId)) counts.department += 1;
    if (project.owningNodeId === member.homeNodeId) counts.team += 1;
    if (project.ownerMembershipId === member.id) counts.own += 1;
  }

  return {
    overdueTasks,
    overdueTasksPerAssignee: perAssignee,
    openProjectsPerAccount: openPerAccount,
    checklistCompletion: completion,
    visibleProjects: { memberEmail, counts },
  };
}

const fixture = buildTwoTenantFixture();

describe.each(fixture.tenants)('expected facts of $key', (tenant) => {
  const expected = EXPECTED[tenant.key];

  it('equal the values recomputed from the raw records', () => {
    expect(recompute(fixture, tenant)).toEqual(expected);
  });

  it('do not depend on the seed', () => {
    const other = buildTwoTenantFixture({ seed: 'another-seed' });
    const same = must(other.tenants.find((t) => t.key === tenant.key));
    expect(recompute(other, same)).toEqual(expected);
  });

  it('stop matching when one overdue task is added', () => {
    const copy = structuredClone(fixture);
    const task = must(copy.tasks.find((t) => t.tenantId === tenant.id && t.status !== 'done'));
    (copy.tasks as FixtureTask[]).push({ ...task, id: 'extra', dueDate: dateFromNow(-1) });
    const actual = recompute(copy, tenant);
    expect(actual.overdueTasks).toBe(expected.overdueTasks + 1);
    expect(actual).not.toEqual(expected);
  });

  it('give four different result sets for the four scopes', () => {
    const { own, team, department, organization } = expected.visibleProjects.counts;
    expect(own).toBeGreaterThan(0);
    expect(team).toBeGreaterThan(own);
    expect(department).toBeGreaterThan(team);
    expect(organization).toBeGreaterThan(department);
  });
});
