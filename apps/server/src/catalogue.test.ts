import * as audit from '@aibos/audit';
import * as authz from '@aibos/authz';
import * as config from '@aibos/config';
import * as contracts from '@aibos/contracts';
import * as db from '@aibos/db';
import * as events from '@aibos/events';
import * as identity from '@aibos/identity';
import type { Sessions } from '@aibos/identity';
import * as organization from '@aibos/organization';
import * as platform from '@aibos/platform';
import * as registry from '@aibos/registry';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertServedPermissions } from './api.ts';
import { CATALOGUE, OPERATIONS } from './catalogue.ts';
import { undeclaredTables } from './entity-tables.ts';
import { collectRoutes, routePackages } from './routes.ts';

const routes = collectRoutes(
  routePackages({ ping: () => Promise.resolve(), sessions: {} as Sessions }),
);

describe('the catalogue of the server', () => {
  it('holds the seven permissions of today, with their scopes', () => {
    expect(CATALOGUE.permissions.map(({ key, effect, scopes }) => [key, effect, scopes])).toEqual([
      ['platform.tenant.read', 'read', ['organization']],
      ['organization.node.read', 'read', ['organization']],
      ['organization.node.manage', 'write', ['organization']],
      ['authz.role.read', 'read', ['organization']],
      ['authz.role.manage', 'write', ['organization']],
      ['authz.assignment.read', 'read', ['organization']],
      ['authz.assignment.manage', 'write', ['organization']],
    ]);
    expect(CATALOGUE.modules).toEqual(
      ['platform', 'organization', 'authz', 'identity', 'audit'].map((key) => ({
        key,
        kind: 'core',
      })),
    );
  });

  it('covers every route, command, query and member permission', () => {
    expect(() => {
      assertServedPermissions(routes);
    }).not.toThrow();
  });

  /** Every package that the server imports; the first test keeps the two lists one. */
  const PACKAGES: Readonly<Record<string, object>> = {
    '@aibos/audit': audit,
    '@aibos/authz': authz,
    '@aibos/config': config,
    '@aibos/contracts': contracts,
    '@aibos/db': db,
    '@aibos/events': events,
    '@aibos/identity': identity,
    '@aibos/organization': organization,
    '@aibos/platform': platform,
    '@aibos/registry': registry,
  };

  it('is checked against every package that the server imports', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    const imported = Object.keys(manifest.dependencies).filter((name) =>
      name.startsWith('@aibos/'),
    );
    expect(Object.keys(PACKAGES).sort()).toEqual(imported.sort());
  });

  it('is given every command and query that a package exports', () => {
    const exported = Object.values(PACKAGES)
      .flatMap((entry) => Object.values(entry) as unknown[])
      .filter(
        (value) =>
          typeof value === 'object' &&
          value !== null &&
          'permission' in value &&
          'execute' in value,
      );
    expect(exported.length).toBeGreaterThan(0);
    expect([...OPERATIONS].map(({ id }) => id).sort()).toEqual(
      exported.map((value) => (value as unknown as { id: string }).id).sort(),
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
