import type { Sessions } from '@aibos/identity';
import * as organization from '@aibos/organization';
import { describe, expect, it } from 'vitest';
import { assertServedPermissions } from './api.ts';
import { CATALOGUE, OPERATIONS } from './catalogue.ts';
import { undeclaredTables } from './entity-tables.ts';
import { collectRoutes, routePackages } from './routes.ts';

const routes = collectRoutes(
  routePackages({ ping: () => Promise.resolve(), sessions: {} as Sessions }),
);

describe('the catalogue of the server', () => {
  it('holds the three permissions of today, with their scopes', () => {
    expect(CATALOGUE.permissions.map(({ key, effect, scopes }) => [key, effect, scopes])).toEqual([
      ['platform.tenant.read', 'read', ['organization']],
      ['organization.node.read', 'read', ['organization']],
      ['organization.node.manage', 'write', ['organization']],
    ]);
    expect(CATALOGUE.modules).toEqual(
      ['platform', 'organization', 'identity', 'audit'].map((key) => ({ key, kind: 'core' })),
    );
  });

  it('covers every route, command, query and member permission', () => {
    expect(() => {
      assertServedPermissions(routes);
    }).not.toThrow();
  });

  it('is given every command and query that a package exports', () => {
    const exported = Object.values(organization).filter(
      (value) => typeof value === 'object' && 'permission' in value && 'execute' in value,
    );
    expect(exported.length).toBeGreaterThan(0);
    expect([...OPERATIONS].map(({ id }) => id).sort()).toEqual(
      exported.map((value) => (value as { id: string }).id).sort(),
    );
  });
});

describe('the tenant tables against the entities', () => {
  const catalogue = { tables: ['app.thing'] };
  const check = (tables: string[], excused: Record<string, string>) =>
    undeclaredTables(tables, catalogue, excused);

  it('pass where each is declared or excused', () => {
    expect(check(['app.thing', 'app.join'], { 'app.join': 'a join table' })).toEqual([]);
  });

  it.each<[string, string[], Record<string, string>, string]>([
    ['a new table', ['app.thing', 'app.other'], {}, 'app.other is named by no entity'],
    ['an entry for no table', ['app.thing'], { 'app.gone': 'x' }, 'app.gone is on the list and is'],
    ['an entry for a declared one', ['app.thing'], { 'app.thing': 'x' }, 'and declared'],
    ['an entry without a reason', ['app.thing', 'app.j'], { 'app.j': ' ' }, 'without a reason'],
    ['an entity without a table', [], {}, 'app.thing is named by an entity and is no tenant'],
  ])('are refused for %s', (_, tables, excused, message) => {
    expect(check(tables, excused).join()).toContain(message);
  });
});
