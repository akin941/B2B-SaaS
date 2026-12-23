import { createInterimPolicy } from '@aibos/authz';
import { describe, expect, it } from 'vitest';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from './routes.ts';

const routes = collectRoutes(routePackages({ ping: () => Promise.resolve() }));

describe('the routes of the server', () => {
  it('are the two public health routes and the five of the organization tree', () => {
    expect(
      routes.map(({ id, method, access }) => [
        id,
        method,
        access.kind === 'tenant' ? access.permission : access.kind,
      ]),
    ).toEqual([
      ['health.live', 'GET', 'public'],
      ['health.ready', 'GET', 'public'],
      ['organization.tree.read', 'GET', 'organization.node.read'],
      ['organization.node.create', 'POST', 'organization.node.manage'],
      ['organization.node.rename', 'PATCH', 'organization.node.manage'],
      ['organization.node.move', 'POST', 'organization.node.manage'],
      ['organization.node.archive', 'POST', 'organization.node.manage'],
    ]);
  });

  it('list every record id of their inputs', () => {
    const named = routes.flatMap(({ id, resourceIds }) =>
      resourceIds.map((ref) => `${id} ${ref.in}.${ref.field}`),
    );
    expect(named).toEqual([
      'organization.node.create body.parentId',
      'organization.node.rename params.id',
      'organization.node.move params.id',
      'organization.node.move body.newParentId',
      'organization.node.archive params.id',
    ]);
  });

  it('give members read permissions only, and no change of the tree', () => {
    expect(INTERIM_MEMBER_PERMISSIONS).toEqual(['organization.node.read']);
    for (const permission of INTERIM_MEMBER_PERMISSIONS) expect(permission).toMatch(/\.read$/);
    expect(() =>
      createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS }),
    ).not.toThrow();
  });
});
