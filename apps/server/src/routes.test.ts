import { createInterimPolicy } from '@aibos/authz';
import type { Sessions } from '@aibos/identity';
import { archiveNode, createNode, moveNode, readTree, renameNode } from '@aibos/organization';
import { describe, expect, it } from 'vitest';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from './routes.ts';

const routes = collectRoutes(
  routePackages({ ping: () => Promise.resolve(), sessions: {} as Sessions }),
);

describe('the routes of the server', () => {
  it('are public only where nobody can have a session yet', () => {
    expect(routes.map(({ id, access }) => [id, access.kind])).toEqual([
      ['health.live', 'public'],
      ['health.ready', 'public'],
      ['session.create', 'public'],
      ['session.delete', 'session'],
      ['session.read', 'session'],
      ['session.tenant.select', 'session'],
      ['tenant.read', 'tenant'],
      ['organization.tree.read', 'tenant'],
      ['organization.node.create', 'tenant'],
      ['organization.node.rename', 'tenant'],
      ['organization.node.move', 'tenant'],
      ['organization.node.archive', 'tenant'],
    ]);
  });

  it('include the five of the organization tree, each with its method and permission', () => {
    const tree = routes.filter(({ id }) => id.startsWith('organization.'));
    expect(
      tree.map(({ id, method, access }) => [
        id,
        method,
        access.kind === 'tenant' ? access.permission : access.kind,
      ]),
    ).toEqual([
      ['organization.tree.read', 'GET', 'organization.node.read'],
      ['organization.node.create', 'POST', 'organization.node.manage'],
      ['organization.node.rename', 'PATCH', 'organization.node.manage'],
      ['organization.node.move', 'POST', 'organization.node.manage'],
      ['organization.node.archive', 'POST', 'organization.node.manage'],
    ]);
  });

  it('ask for the permission of the command or query that each runs', () => {
    const operations = [readTree, createNode, renameNode, moveNode, archiveNode];
    for (const { id, permission } of operations) {
      expect(routes.find((route) => route.id === id)?.access).toEqual({
        kind: 'tenant',
        permission,
      });
    }
    expect(INTERIM_MEMBER_PERMISSIONS).toContain(readTree.permission);
    expect(INTERIM_MEMBER_PERMISSIONS).not.toContain(createNode.permission);
  });

  it('list every record id of their inputs', () => {
    const named = routes.flatMap(({ id, resourceIds }) =>
      resourceIds.map((ref) => `${id} ${ref.in}.${ref.field}`),
    );
    expect(named).toEqual([
      'session.tenant.select body.membershipId',
      'organization.node.create body.parentId',
      'organization.node.rename params.id',
      'organization.node.move params.id',
      'organization.node.move body.newParentId',
      'organization.node.archive params.id',
    ]);
  });

  it('give members read permissions only, and no change of the tree', () => {
    expect(INTERIM_MEMBER_PERMISSIONS).toEqual(['organization.node.read', 'platform.tenant.read']);
    for (const permission of INTERIM_MEMBER_PERMISSIONS) expect(permission).toMatch(/\.read$/);
    expect(() =>
      createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS }),
    ).not.toThrow();
  });
});
