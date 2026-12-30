/** `sync-catalogue` against a migrated database: what it writes, what it refuses and never touches. */
import {
  catalogueOf,
  definePermissions,
  type EntityDeclaration,
  type ModuleDeclaration,
} from '@aibos/authz';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { migrateToLatest } from '@aibos/db/migrate';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DECLARATIONS } from '../src/catalogue.ts';
import { writeCatalogue } from '../src/sync-catalogue.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let roots: string[];

beforeEach(async () => {
  roots = await findMigrationRoots(repositoryRoot);
  scratch = await createScratchDatabase({ migrationRoots: roots });
  superuser = await scratch.connect('superuser');
});
afterEach(async () => {
  await superuser.end();
  await scratch.drop();
});

const owner = () => localConnection({ role: 'app_owner', database: scratch.name });

/** Runs one synchronisation and says what it printed. */
async function sync(declarations: readonly ModuleDeclaration[] = DECLARATIONS): Promise<string[]> {
  const lines: string[] = [];
  await writeCatalogue(owner(), (line) => lines.push(line), catalogueOf(declarations));
  return lines;
}

const entity = (change: Partial<EntityDeclaration> = {}): EntityDeclaration => ({
  resource: 'node',
  table: 'app.org_node',
  scopes: ['organization'],
  actions: [
    { action: 'read', effect: 'read', description: 'Read the organization tree' },
    {
      action: 'manage',
      effect: 'write',
      description: 'Create, rename, move and archive organization nodes',
    },
  ],
  ...change,
});
/** The product's catalogue with another organization module. */
const withOrganization = (change: Partial<EntityDeclaration> = {}) => [
  ...DECLARATIONS.filter(({ module }) => module !== 'organization'),
  definePermissions({ module: 'organization', entities: [entity(change)] }),
];
const EXTRA = definePermissions({
  module: 'extra',
  entities: [
    {
      ...{ resource: 'thing', table: 'app.extra_thing', scopes: ['own', 'organization'] },
      actions: [{ action: 'manage', effect: 'write', description: 'Change things' }],
    },
  ],
});

const rows = async (sql: string) => (await superuser.query(sql)).rows as unknown[];
const stored = async () => ({
  modules: await rows('SELECT xmin::text, * FROM app.module ORDER BY key'),
  permissions: await rows('SELECT xmin::text, * FROM app.permission ORDER BY key'),
});

describe('a synchronisation', () => {
  it('writes the catalogue of the product, and a second one writes nothing', async () => {
    const first = await sync();
    expect(first).toEqual([
      'added core module platform',
      'added core module organization',
      'added core module authz',
      'added core module identity',
      'added core module audit',
      'added permission platform.tenant.read',
      'added permission organization.node.read',
      'added permission organization.node.manage',
      'added permission authz.role.read',
      'added permission authz.role.manage',
      'added permission authz.assignment.read',
      'added permission authz.assignment.manage',
    ]);
    const before = await stored();
    expect(await sync()).toEqual(['the catalogue is up to date']);
    // `xmin` included: not one row was written again.
    expect(await stored()).toEqual(before);
  });

  it('adds a module and a permission, a new description and a scope', async () => {
    await sync();
    const changed = withOrganization({
      scopes: ['department', 'organization'],
      actions: [
        { action: 'read', effect: 'read', description: 'See the organization tree' },
        entity().actions[1] as EntityDeclaration['actions'][number],
      ],
    });
    expect(await sync([...changed, EXTRA])).toEqual([
      'added optional module extra',
      'added permission extra.thing.manage',
      'permission organization.node.read: scope department added',
      'permission organization.node.read: description updated',
      'permission organization.node.manage: scope department added',
    ]);
    expect(
      await rows(`SELECT scopes, description FROM app.permission
                  WHERE key = 'organization.node.read'`),
    ).toEqual([
      { scopes: ['department', 'organization'], description: 'See the organization tree' },
    ]);
  });

  it('run twice at the same time adds everything once', async () => {
    const runs = await Promise.all([sync(), sync(), sync()]);
    expect(runs.filter((lines) => lines[0] === 'the catalogue is up to date')).toHaveLength(2);
    expect(await rows('SELECT key FROM app.permission')).toHaveLength(7);
  });

  it.each<[string, () => readonly ModuleDeclaration[], RegExp]>([
    [
      'a permission is gone from the code',
      () =>
        withOrganization({
          actions: [{ action: 'read', effect: 'read', description: 'Read the tree' }],
        }),
      /organization\.node\.manage: in the database and no longer in the code/,
    ],
    [
      'an effect changes',
      () =>
        withOrganization({
          actions: entity().actions.map((each) => ({ ...each, effect: 'write' as const })),
        }),
      /organization\.node\.read: the effect changes from read to write/,
    ],
    [
      'a scope disappears',
      () => withOrganization({ scopes: ['own'] }),
      /organization\.node\.read: the scope organization disappears/,
    ],
    [
      'a module is gone from the code',
      () => DECLARATIONS.filter(({ module }) => module !== 'platform'),
      /platform\.tenant\.read: in the database and no longer in the code/,
    ],
  ])('stops and changes nothing where %s', async (_, declarations, message) => {
    await sync();
    const before = await stored();
    // With something to add in the same run: nothing of it is written either.
    await expect(sync([...declarations(), EXTRA])).rejects.toThrow(message);
    expect(await stored()).toEqual(before);
  });

  it('stops where the database holds a module as another kind', async () => {
    await superuser.query(`ALTER TABLE app.module DROP CONSTRAINT module_kind_check;
                           INSERT INTO app.module (key, kind) VALUES ('extra', 'core')`);
    await expect(sync([...DECLARATIONS, EXTRA])).rejects.toThrow(
      'module extra: core in the database, optional in the code',
    );
    expect(await rows('SELECT key FROM app.permission')).toEqual([]);
  });

  it('stops where a module without a permission is gone from the code', async () => {
    const idle = definePermissions({ module: 'idle', entities: [] });
    await sync([...DECLARATIONS, idle]);
    const before = await stored();
    await expect(sync([...DECLARATIONS, EXTRA])).rejects.toThrow(
      'module idle: in the database and no longer in the code',
    );
    expect(await stored()).toEqual(before);
    // Marked by a migration it is history, and its row stays.
    await superuser.query(`UPDATE app.module SET removed_at = now() WHERE key = 'idle'`);
    expect(await sync([...DECLARATIONS, EXTRA])).toContain('added optional module extra');
    await expect(sync([...DECLARATIONS, idle, EXTRA])).rejects.toThrow(
      'module idle: was removed and is declared again',
    );
  });

  it.each([
    ['the lock of a migration', 'SELECT pg_advisory_lock(4207849130077)'],
    ['a table of the catalogue', 'BEGIN; LOCK TABLE app.permission IN ACCESS EXCLUSIVE MODE'],
  ])('gives up, and says so, where another holds %s', async (_, take) => {
    await sync();
    const holder = await scratch.connect('superuser');
    try {
      await holder.query(take);
      await expect(
        writeCatalogue(owner(), () => undefined, undefined, { lockWaitMs: 500 }),
      ).rejects.toThrow('another migration or synchronisation holds a lock: gave up after 500 ms');
    } finally {
      await holder.end();
    }
  });

  it('runs as the owner alone', async () => {
    const runtime = localConnection({ role: 'app_runtime', database: scratch.name });
    await expect(writeCatalogue(runtime, () => undefined)).rejects.toThrow('only as app_owner');
  });

  it('names the migrations where they have not run', async () => {
    const empty = await createScratchDatabase();
    try {
      const connection = localConnection({ role: 'app_owner', database: empty.name });
      await expect(writeCatalogue(connection, () => undefined)).rejects.toThrow(
        'run the migrations first',
      );
    } finally {
      await empty.drop();
    }
  });
});

/** Everything in the database that gives somebody something. */
const GRANTS = `
SELECT 'relation' AS what, n.nspname || '.' || c.relname AS of, c.relacl::text AS holds,
       c.relrowsecurity::text || c.relforcerowsecurity::text AS rls
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
UNION ALL
SELECT 'column', a.attrelid::regclass::text || '.' || a.attname, a.attacl::text, ''
  FROM pg_attribute a WHERE a.attacl IS NOT NULL
UNION ALL SELECT 'schema', nspname, nspacl::text, '' FROM pg_namespace
UNION ALL SELECT 'function', oid::regprocedure::text, proacl::text, prosecdef::text FROM pg_proc
  WHERE pronamespace = 'app'::regnamespace
UNION ALL SELECT 'default', defaclobjtype::text || defaclnamespace::text, defaclacl::text, ''
  FROM pg_default_acl
UNION ALL SELECT 'member', roleid::regrole::text, member::regrole::text, '' FROM pg_auth_members
UNION ALL SELECT 'role', rolname, concat(rolsuper, rolbypassrls, rolcreaterole, rolinherit), ''
  FROM pg_roles WHERE rolname LIKE 'app\\_%'
UNION ALL SELECT 'policy', polrelid::regclass::text || '.' || polname,
  concat(polcmd, polroles::regrole[]::text, pg_get_expr(polqual, polrelid)),
  pg_get_expr(polwithcheck, polrelid) FROM pg_policy
UNION ALL SELECT 'entitlement', tenant_id::text || module_key, xmin::text, '' FROM app.entitlement
UNION ALL SELECT 'state', tenant_id::text || module_key, xmin::text, state FROM app.module_state
UNION ALL SELECT 'membership', id::text, xmin::text, status FROM app.membership
UNION ALL SELECT 'permission', key, concat(effect, scopes::text, removed_at), ''
  FROM app.permission WHERE module_key <> 'extra'
ORDER BY 1, 2, 3, 4`;

describe('a synchronisation with a larger catalogue', () => {
  it('widens nothing: every grant of the database is as it was', async () => {
    await sync([...DECLARATIONS, definePermissions({ module: 'sample', entities: [] })]);
    // Somebody who holds something: a member, a grant of a module and its switch.
    await superuser.query(`
      INSERT INTO app.tenant (id, slug, name, locale, base_currency)
        VALUES ('00000000-0000-4000-8000-000000000001', 't', 'T', 'en', 'EUR');
      INSERT INTO app.app_user (id, email, display_name)
        VALUES ('00000000-0000-4000-8000-000000000002', 'a@example.test', 'A');
      INSERT INTO app.membership (tenant_id, id, user_id, type)
        VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(),
                '00000000-0000-4000-8000-000000000002', 'internal');
      INSERT INTO app.entitlement (tenant_id, id, module_key, valid_from)
        VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), 'sample', now());
      INSERT INTO app.module_state (tenant_id, id, module_key, state, enabled_at)
        VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), 'sample', 'enabled', now())`);
    const before = await rows(GRANTS);
    expect(before.length).toBeGreaterThan(100);

    const larger = [
      ...withOrganization({ scopes: ['own', 'organization'] }),
      definePermissions({ module: 'sample', entities: [] }),
      EXTRA,
    ];
    const done = await sync(larger);
    expect(done).toContain('added permission extra.thing.manage');
    expect(done).toContain('permission organization.node.read: scope own added');

    // Exactly the one scope more, on the two permissions of the entity, and nothing else.
    let widened = 0;
    const expected = before.map((row) => {
      const { what, of, holds } = row as { what: string; of: string; holds: string };
      if (what !== 'permission' || !of.startsWith('organization.node.')) return row;
      widened += 1;
      return { ...(row as object), holds: holds.replace('{organization}', '{own,organization}') };
    });
    expect(widened).toBe(2);
    expect(await rows(GRANTS)).toEqual(expected);
    expect(await rows('SELECT key, effect FROM app.permission ORDER BY key')).toHaveLength(8);
    // The new module is nobody's: no tenant has a row of it.
    expect(
      await rows(`SELECT 1 FROM app.entitlement WHERE module_key = 'extra'
                  UNION ALL SELECT 1 FROM app.module_state WHERE module_key = 'extra'`),
    ).toEqual([]);
  });
});

/** docs/security/PERMISSION_CATALOGUE.md: the example migration. */
const RENAME = resolve(repositoryRoot, 'packages/testing/fixtures/catalogue-rename');
const RENAMED = withOrganization({
  actions: [
    { action: 'read', effect: 'read', description: 'Read the organization tree' },
    { action: 'edit', effect: 'write', description: 'Change organization nodes' },
  ],
});

describe('a rename', () => {
  it.each([
    ['a database that held the old key', true],
    ['a new one', false],
  ])('takes a migration, on %s', async (_, held) => {
    if (held) {
      await sync();
      await expect(sync(RENAMED)).rejects.toThrow('organization.node.manage: in the database');
    }
    await migrateToLatest({ connection: owner(), roots: [...roots, RENAME], log: () => undefined });
    expect(await sync(RENAMED)).toContain('added permission organization.node.edit');
    expect(
      await rows(`SELECT key, removed_at IS NOT NULL AS removed FROM app.permission
                  WHERE module_key = 'organization' ORDER BY key`),
    ).toEqual([
      { key: 'organization.node.edit', removed: false },
      { key: 'organization.node.manage', removed: true },
      { key: 'organization.node.read', removed: false },
    ]);
    // The old code, or a change of mind: the removed key is declared again.
    await expect(sync()).rejects.toThrow(
      'organization.node.manage: was removed and is declared again',
    );
  });
});

describe('the catalogue tables', () => {
  it.each([
    [
      'a key that names another module',
      `INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
       VALUES ('platform.node.read', 'organization', 'node', 'read', 'read', '{own}', 'x')`,
      'permission_key_check',
    ],
    [
      'an unknown scope',
      `INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
       VALUES ('platform.a.read', 'platform', 'a', 'read', 'read', '{branch}', 'x')`,
      'permission_scopes_check',
    ],
    [
      'no scope',
      `INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
       VALUES ('platform.a.read', 'platform', 'a', 'read', 'read', '{}', 'x')`,
      'permission_scopes_check',
    ],
    [
      'a module that claims to be core',
      `INSERT INTO app.module (key, kind) VALUES ('sample', 'core')`,
      'module_kind_check',
    ],
    [
      'a core module that claims to be optional',
      `INSERT INTO app.module (key, kind) VALUES ('audit', 'optional')`,
      'module_kind_check',
    ],
  ])('refuse %s', async (_, insert, constraint) => {
    await superuser.query(`INSERT INTO app.module (key, kind)
                           VALUES ('platform', 'core'), ('organization', 'core')`);
    await expect(superuser.query(insert)).rejects.toMatchObject({ constraint });
  });
});
