import { describe, expect, it } from 'vitest';
import {
  assertCatalogued,
  assertDeployed,
  CatalogueError,
  catalogueOf,
  definePermissions,
  syncCatalogue,
  type EntityDeclaration,
  type OwnerQueries,
  type PermissionKey,
  type PermissionUses,
} from './index.ts';
import { planSync, type Stored, type StoredPermission } from './sync.ts';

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

  it('keeps which table each permission is about', () => {
    expect(declare().permissions.map(({ table }) => table)).toEqual(['app.thing', 'app.thing']);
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

const row = (action: 'read' | 'manage', change: Partial<StoredPermission> = {}) => ({
  ...{ key: `sample.thing.${action}`, module: 'sample', resource: 'thing', action },
  effect: action === 'read' ? 'read' : 'write',
  scopes: ['organization'],
  description: action === 'read' ? 'Read things' : 'Change things',
  removed: false,
  ...change,
});
const held = { key: 'sample', kind: 'optional', removed: false };
const stored = (...permissions: StoredPermission[]): Stored => ({ modules: [held], permissions });

describe('the database at start-up', () => {
  const full = stored(row('read'), row('manage'));
  const newer = { key: 'newer.a.read', module: 'newer', resource: 'a', action: 'read' };
  const check = (deployed: Stored) => () => {
    assertDeployed(catalogue, deployed);
  };

  it('may hold more than the code declares, a scope included', () => {
    const more: Stored = {
      modules: [held, { key: 'newer', kind: 'optional', removed: false }],
      permissions: [
        row('read', { scopes: ['own', 'organization'] }),
        row('manage'),
        row('read', newer),
      ],
    };
    expect(check(more)).not.toThrow();
  });

  const doc = 'docs/security/PERMISSION_CATALOGUE.md';
  it.each<[string, Stored, string]>([
    ['lacks a module', { ...full, modules: [] }, 'module sample is missing'],
    ['lacks a permission', stored(row('read')), 'permission sample.thing.manage is missing'],
    [
      'lacks a scope',
      stored(row('read', { scopes: [] }), row('manage')),
      'permission sample.thing.read lacks the scope organization',
    ],
  ])('is told to synchronise where it %s and that would do', (_, deployed, message) => {
    expect(check(deployed)).toThrow(message);
    expect(check(deployed)).toThrow('run `pnpm db:sync-catalogue`');
    expect(check(deployed)).toThrow(`or this is an older version than the database (${doc})`);
  });

  it.each<[string, Stored, string]>([
    [
      'holds a module as another kind',
      { ...full, modules: [{ ...held, kind: 'core' }] },
      'module sample is core',
    ],
    [
      'holds a module as removed',
      { ...full, modules: [{ ...held, removed: true }] },
      'module sample is marked removed',
    ],
    [
      'holds a permission as removed',
      stored(row('read'), row('manage', { removed: true })),
      'sample.thing.manage is marked removed',
    ],
    [
      'holds one with another effect',
      stored(row('read'), row('manage', { effect: 'read' })),
      'sample.thing.manage has the effect read',
    ],
    [
      'lacks one and holds one that this code does not declare',
      stored(row('read'), row('read', { key: 'sample.thing.export', action: 'export' })),
      'permission sample.thing.manage is missing',
    ],
  ])('is not sent to a synchronisation that would refuse: it %s', (_, deployed, message) => {
    expect(check(deployed)).toThrow(message);
    expect(check(deployed)).not.toThrow('run `pnpm db:sync-catalogue`');
    expect(check(deployed)).toThrow('this is an older version than the database');
    expect(check(deployed)).toThrow(doc);
  });
});

describe('the plan of a synchronisation', () => {
  it('adds what is missing, and does nothing to what is there', () => {
    const fresh = planSync({ modules: [], permissions: [] }, catalogue);
    expect(fresh.modules).toEqual([{ key: 'sample', kind: 'optional' }]);
    expect(fresh.added.map(({ key }) => key)).toEqual(['sample.thing.read', 'sample.thing.manage']);
    expect(planSync(stored(row('read'), row('manage')), catalogue)).toEqual({
      ...{ modules: [], added: [], changed: [] },
    });
  });

  /** What a synchronisation prints, against these rows. */
  const run = (state: Stored, of = catalogue) => {
    const db: OwnerQueries = {
      lockWaitAtMost: (ms) => Promise.resolve(ms),
      query: (text) =>
        Promise.resolve({
          rows: text.startsWith('SELECT key, kind')
            ? [...state.modules]
            : text.startsWith('SELECT')
              ? [...state.permissions]
              : [],
        }) as ReturnType<OwnerQueries['query']>,
    };
    return syncCatalogue(db, of);
  };

  it('says each scope it adds, apart from a new description', async () => {
    const wider = catalogueOf([declare({ scopes: ['own', 'team', 'organization'] })]);
    const state = stored(row('read', { description: 'Old' }), row('manage', { scopes: ['own'] }));
    expect(await run(state, wider)).toEqual([
      'permission sample.thing.read: scope own added',
      'permission sample.thing.read: scope team added',
      'permission sample.thing.read: description updated',
      'permission sample.thing.manage: scope team added',
      'permission sample.thing.manage: scope organization added',
    ]);
  });

  it('compares scopes as sets, and repairs one stored twice in the open', async () => {
    const two = catalogueOf([declare({ scopes: ['own', 'organization'] })]);
    const unordered = row('read', { scopes: ['organization', 'own'] });
    const both = row('manage', { scopes: ['own', 'organization'] });
    expect(await run(stored(unordered, both), two)).toEqual([]);
    // As long as what is declared, and not the same set.
    const doubled = stored(unordered, row('manage', { scopes: ['own', 'own'] }));
    expect(await run(doubled, two)).toEqual([
      'permission sample.thing.manage: scope organization added',
      'permission sample.thing.manage: a scope was stored twice, now once',
    ]);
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
      { modules: [{ ...held, kind: 'core' }], permissions: [] },
      'module sample: core in the database, optional in the code',
    ],
    [
      'a module that is gone from the code',
      {
        modules: [held, { key: 'gone', kind: 'optional', removed: false }],
        permissions: [],
      },
      'module gone: in the database and no longer in the code',
    ],
    [
      'a removed module that is declared again',
      { modules: [{ ...held, removed: true }], permissions: [] },
      'module sample: was removed and is declared again',
    ],
  ])('stops at %s', (_, state, message) => {
    expect(() => planSync(state, catalogue)).toThrow(message);
    expect(() => planSync(state, catalogue)).toThrow('nothing was changed');
    expect(() => planSync(state, catalogue)).toThrow(
      'older version than the database (docs/security/PERMISSION_CATALOGUE.md)',
    );
  });

  it('leaves a removed module alone', () => {
    const gone = { key: 'gone', kind: 'optional', removed: true };
    expect(planSync({ modules: [held, gone], permissions: [] }, catalogue).modules).toEqual([]);
  });

  it('lists everything that stops it at once', () => {
    const state = stored(row('read', { effect: 'write', scopes: ['team', 'organization'] }));
    expect(() => planSync(state, catalogue)).toThrow(/effect changes[^]*scope team disappears/);
  });
});
