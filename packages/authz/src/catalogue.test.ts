import { describe, expect, it } from 'vitest';
import {
  assertCatalogued,
  assertDeployed,
  CatalogueError,
  catalogueOf,
  definePermissions,
  planSync,
  type Deployed,
  type EntityDeclaration,
  type PermissionKey,
  type PermissionUses,
  type Stored,
  type StoredPermission,
} from './index.ts';

const entity = (change: Partial<EntityDeclaration> = {}): EntityDeclaration => ({
  resource: 'thing',
  table: 'app.thing',
  scopes: ['organization'],
  actions: [
    { action: 'read', effect: 'read', description: 'Read things' },
    { action: 'manage', effect: 'write', description: 'Change things' },
  ],
  ...change,
});
const declare = (change: Partial<EntityDeclaration> = {}, module = 'sample') =>
  definePermissions({ module, entities: [entity(change)] });
const catalogue = catalogueOf([declare()]);

describe('a declaration', () => {
  it('derives each key, orders the scopes and cannot be changed afterwards', () => {
    const made = declare({ scopes: ['organization', 'own'] });
    expect(made.kind).toBe('optional');
    expect(made.permissions.map(({ key, effect, scopes }) => [key, effect, scopes])).toEqual([
      ['sample.thing.read', 'read', ['own', 'organization']],
      ['sample.thing.manage', 'write', ['own', 'organization']],
    ]);
    expect(Object.isFrozen(made)).toBe(true);
    expect(Object.isFrozen(made.permissions[0])).toBe(true);
    expect(Object.isFrozen(made.permissions[0]?.scopes)).toBe(true);
  });

  it.each(['platform', 'organization', 'identity', 'audit'])('of %s is core', (module) => {
    expect(definePermissions({ module, entities: [] }).kind).toBe('core');
  });

  const read = { action: 'read', effect: 'read', description: 'x' } as const;
  it.each<[string, () => unknown, string]>([
    ['a malformed module key', () => declare({}, 'Sample'), 'malformed module key'],
    ['a malformed resource', () => declare({ resource: 'a.b' }), 'malformed resource'],
    ['a malformed action', () => declare({ actions: [{ ...read, action: 'Read' }] }), 'malformed'],
    ['a key that is too long', () => declare({ resource: 'a'.repeat(200) }), 'too long key'],
    ['a table without a schema', () => declare({ table: 'thing' }), 'schema.table'],
    ['an entity without scopes', () => declare({ scopes: [] }), 'no scope'],
    ['an unknown scope', () => declare({ scopes: ['branch' as 'own'] }), 'unknown scope branch'],
    ['a scope twice', () => declare({ scopes: ['own', 'own'] }), 'a scope is named twice'],
    ['an entity without actions', () => declare({ actions: [] }), 'no action'],
    ['an action twice', () => declare({ actions: [read, read] }), 'action read is declared twice'],
    [
      'an entity twice',
      () => definePermissions({ module: 'sample', entities: [entity(), entity()] }),
      'the entity thing is declared twice',
    ],
    [
      'two entities of one table',
      () =>
        definePermissions({ module: 'sample', entities: [entity(), entity({ resource: 'o' })] }),
      'two entities name the table app.thing',
    ],
    [
      'an unknown effect',
      () => declare({ actions: [{ ...read, effect: 'delete' as 'read' }] }),
      'the effect is read or write',
    ],
    ['no description', () => declare({ actions: [{ ...read, description: ' ' }] }), 'description'],
    [
      'a description of two lines',
      () => declare({ actions: [{ ...read, description: 'a\nb' }] }),
      'description',
    ],
  ])('refuses %s', (_, make, message) => {
    expect(make).toThrow(CatalogueError);
    expect(make).toThrow(message);
  });
});

describe('the catalogue', () => {
  it('finds a permission by its key, and nothing else', () => {
    expect(catalogue.find('sample.thing.read')?.effect).toBe('read');
    expect(catalogue.find('sample.thing.delete')).toBeUndefined();
    expect(catalogue.find('constructor')).toBeUndefined();
  });

  it('refuses two declarations of one module', () => {
    const other = declare({ resource: 'other', table: 'app.other' });
    expect(() => catalogueOf([declare(), other])).toThrow('Two packages declare the module sample');
  });

  it('refuses two modules that name one table', () => {
    expect(() => catalogueOf([declare(), declare({}, 'second')])).toThrow(
      'Two modules declare the table app.thing',
    );
  });

  it('refuses what only looks like a declaration', () => {
    expect(() => catalogueOf([{ ...declare() }])).toThrow('not made by definePermissions');
  });
});

describe('what names a permission', () => {
  const none: PermissionUses = { routes: [], operations: [], memberPermissions: [] };
  const route = (method: string, permission: PermissionKey, reads?: boolean) => ({
    ...none,
    routes: [{ id: 'sample.route', method, permission, ...(reads !== undefined && { reads }) }],
  });

  it.each<[string, PermissionUses]>([
    ['a GET route that reads', route('GET', 'sample.thing.read')],
    ['a POST route that says it only reads', route('POST', 'sample.thing.read', true)],
    ['a POST route that writes', route('POST', 'sample.thing.manage')],
    ['a command', { ...none, operations: [{ id: 'x', permission: 'sample.thing.manage' }] }],
    ['a read permission for members', { ...none, memberPermissions: ['sample.thing.read'] }],
  ])('passes: %s', (_, uses) => {
    expect(() => {
      assertCatalogued(catalogue, uses);
    }).not.toThrow();
  });

  it.each<[string, PermissionUses, string]>([
    [
      'a route with an unknown permission',
      route('GET', 'sample.thing.raed'),
      'route sample.route names sample.thing.raed, which no package declares',
    ],
    [
      'an operation with an unknown permission',
      { ...none, operations: [{ id: 'sample.op', permission: 'sample.other.read' }] },
      'operation sample.op names sample.other.read',
    ],
    [
      'an unknown permission for members',
      { ...none, memberPermissions: ['sample.other.read'] },
      'the interim policy names sample.other.read',
    ],
    [
      'a POST route with a read permission',
      route('POST', 'sample.thing.read'),
      'POST with the read permission sample.thing.read',
    ],
    [
      'a GET route with a write permission',
      route('GET', 'sample.thing.manage'),
      'only reads, with the write permission',
    ],
    [
      'a route that says it reads, with a write permission',
      route('POST', 'sample.thing.manage', true),
      'only reads, with the write permission',
    ],
    [
      'a write permission for members',
      { ...none, memberPermissions: ['sample.thing.manage'] },
      'gives every member the write permission',
    ],
  ])('is refused: %s', (_, uses, message) => {
    expect(() => {
      assertCatalogued(catalogue, uses);
    }).toThrow(message);
  });
});

describe('the database at start-up', () => {
  const held: Deployed = {
    modules: [{ key: 'sample', kind: 'optional' }],
    permissions: [
      { key: 'sample.thing.read', effect: 'read', removed: false },
      { key: 'sample.thing.manage', effect: 'write', removed: false },
    ],
  };
  const [first, second] = held.permissions;
  if (!first || !second) throw new Error('two rows');

  it('may hold more than the code declares', () => {
    const more: Deployed = {
      modules: [...held.modules, { key: 'newer', kind: 'optional' }],
      permissions: [...held.permissions, { key: 'newer.a.read', effect: 'read', removed: true }],
    };
    expect(() => {
      assertDeployed(catalogue, more);
    }).not.toThrow();
  });

  it.each<[string, Deployed, string]>([
    ['lacks a module', { ...held, modules: [] }, 'module sample is missing'],
    [
      'holds a module as another kind',
      { ...held, modules: [{ key: 'sample', kind: 'core' }] },
      'module sample is core',
    ],
    [
      'lacks a permission',
      { ...held, permissions: [first] },
      'permission sample.thing.manage is missing',
    ],
    [
      'holds one as removed',
      { ...held, permissions: [first, { ...second, removed: true }] },
      'sample.thing.manage is marked removed',
    ],
    [
      'holds one with another effect',
      { ...held, permissions: [first, { ...second, effect: 'read' }] },
      'sample.thing.manage has the effect read',
    ],
  ])('is refused where it %s', (_, deployed, message) => {
    const check = () => {
      assertDeployed(catalogue, deployed);
    };
    expect(check).toThrow(message);
    expect(check).toThrow('pnpm db:sync-catalogue');
  });
});

describe('the plan of a synchronisation', () => {
  const row = (action: 'read' | 'manage', change: Partial<StoredPermission> = {}) => ({
    ...{ key: `sample.thing.${action}`, module: 'sample', resource: 'thing', action },
    effect: action === 'read' ? 'read' : 'write',
    scopes: ['organization'],
    description: action === 'read' ? 'Read things' : 'Change things',
    removed: false,
    ...change,
  });
  const modules = [{ key: 'sample', kind: 'optional' }];
  const stored = (...permissions: StoredPermission[]): Stored => ({ modules, permissions });

  it('adds what is missing, and does nothing to what is there', () => {
    const fresh = planSync({ modules: [], permissions: [] }, catalogue);
    expect(fresh.modules).toEqual([{ key: 'sample', kind: 'optional' }]);
    expect(fresh.added.map(({ key }) => key)).toEqual(['sample.thing.read', 'sample.thing.manage']);
    expect(planSync(stored(row('read'), row('manage')), catalogue)).toEqual({
      ...{ modules: [], added: [], changed: [] },
    });
  });

  it('writes a new description and a scope more', () => {
    const wider = catalogueOf([declare({ scopes: ['own', 'organization'] })]);
    const plan = planSync(stored(row('read', { description: 'Old' }), row('manage')), wider);
    expect(plan.changed.map(({ key }) => key)).toEqual([
      'sample.thing.read',
      'sample.thing.manage',
    ]);
    expect(planSync(stored(row('read', { description: 'Old' })), catalogue).changed).toHaveLength(
      1,
    );
  });

  it('leaves alone what a migration has removed and the code no longer declares', () => {
    const gone = row('read', { key: 'sample.thing.export', removed: true });
    expect(planSync(stored(row('read'), row('manage'), gone), catalogue).changed).toEqual([]);
  });

  it.each<[string, Stored, string]>([
    [
      'a permission that is gone from the code',
      stored(row('read'), row('manage'), row('read', { key: 'sample.thing.export' })),
      'sample.thing.export: in the database and no longer in the code',
    ],
    [
      'an effect that changes',
      stored(row('read', { effect: 'write' }), row('manage')),
      'sample.thing.read: the effect changes from write to read',
    ],
    [
      'a key that moves to another module',
      stored(row('read', { module: 'other' }), row('manage')),
      'sample.thing.read: moved from other.thing.read',
    ],
    [
      'a scope that disappears',
      stored(row('read', { scopes: ['own', 'organization'] }), row('manage')),
      'sample.thing.read: the scope own disappears',
    ],
    [
      'a removed key that is declared again',
      stored(row('read', { removed: true }), row('manage')),
      'sample.thing.read: was removed and is declared again',
    ],
    [
      'a module that changes its kind',
      { modules: [{ key: 'sample', kind: 'core' }], permissions: [] },
      'module sample: core in the database, optional in the code',
    ],
  ])('stops at %s', (_, state, message) => {
    expect(() => planSync(state, catalogue)).toThrow(message);
    expect(() => planSync(state, catalogue)).toThrow('nothing was changed');
  });

  it('lists everything that stops it at once', () => {
    const state = stored(row('read', { effect: 'write', scopes: ['team', 'organization'] }));
    expect(() => planSync(state, catalogue)).toThrow(/effect changes[^]*scope team disappears/);
  });
});
