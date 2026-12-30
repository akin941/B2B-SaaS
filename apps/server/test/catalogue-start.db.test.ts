/**
 * The start of `api` mode against the catalogue of the database, the upgrade of a database that
 * holds rows, and the rule that every tenant table has its entity.
 */
import { definePermissions, type PermissionKey } from '@aibos/authz';
import { findMigrationRoots } from '@aibos/db/migrate';
import { migrateToLatest } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { defineRoute } from '@aibos/registry';
import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assertServedPermissions, startApi } from '../src/api.ts';
import { CATALOGUE, UNDECLARED_TABLES } from '../src/catalogue.ts';
import { undeclaredTables } from '../src/entity-tables.ts';
import { writeCatalogue } from '../src/sync-catalogue.ts';

const secrets = resolve(repositoryRoot, 'infra/compose/.secrets');
const env = (database: string) => {
  const { host = '', port = 0 } = localConnection({ role: 'app_runtime', database });
  return {
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: database, DB_USER: 'app_runtime' },
    DB_PASSWORD_FILE: resolve(secrets, 'app_runtime_password'),
    DB_AUTH_PASSWORD_FILE: resolve(secrets, 'app_auth_password'),
    AUTH_SECRET_FILE: resolve(secrets, 'auth_secret'),
    ...{ AUTH_ORIGIN: 'https://app.example.test', HTTP_PORT: '0' },
  };
};
const start = async (database: string) => {
  const api = await startApi(env(database), { log: () => undefined });
  await api.close();
};

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let roots: string[];
const owner = () => localConnection({ role: 'app_owner', database: scratch.name });
const sync = () => writeCatalogue(owner(), () => undefined);

beforeAll(async () => {
  roots = await findMigrationRoots(repositoryRoot);
});

describe('the start of the API', () => {
  beforeEach(async () => {
    scratch = await createScratchDatabase({ migrationRoots: roots });
    superuser = await scratch.connect('superuser');
  });
  afterEach(async () => {
    await superuser.end();
    await scratch.drop();
  });

  it('is refused before the first synchronisation, and names the command', async () => {
    await expect(start(scratch.name)).rejects.toThrow(
      /pnpm db:sync-catalogue.*module platform is missing/,
    );
  });

  it('succeeds after it, also beside what a newer version has added', async () => {
    await sync();
    await start(scratch.name);
    await superuser.query(`
      INSERT INTO app.module (key, kind) VALUES ('newer', 'optional');
      INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
        VALUES ('newer.a.read', 'newer', 'a', 'read', 'read', '{own}', 'x')`);
    await start(scratch.name);
  });

  it.each([
    [
      'lacks a permission',
      `DELETE FROM app.permission WHERE key = 'organization.node.manage'`,
      'permission organization.node.manage is missing',
    ],
    [
      'holds one as removed',
      `UPDATE app.permission SET removed_at = now() WHERE key = 'platform.tenant.read'`,
      'platform.tenant.read is marked removed',
    ],
    [
      'holds one with another effect',
      `UPDATE app.permission SET effect = 'write' WHERE key = 'organization.node.read'`,
      'organization.node.read has the effect write',
    ],
    ['lacks a module', `DELETE FROM app.module WHERE key = 'audit'`, 'module audit is missing'],
  ])('is refused where the database %s', async (_, change, message) => {
    await sync();
    await superuser.query(change);
    await expect(start(scratch.name)).rejects.toThrow(message);
  });

  it('does not wait for a locked table', async () => {
    await sync();
    const holder = await scratch.connect('superuser');
    try {
      await holder.query('BEGIN; LOCK TABLE app.permission IN ACCESS EXCLUSIVE MODE');
      const started = performance.now();
      await expect(start(scratch.name)).rejects.toThrow(
        'Database check "catalogue" failed: the permission catalogue is locked (55P03)',
      );
      // Far below the 2 s that the role check would give a lock of its own.
      expect(performance.now() - started).toBeLessThan(5_000);
      await holder.query('ROLLBACK');
      await start(scratch.name);
    } finally {
      await holder.end();
    }
  });

  const route = (method: 'GET' | 'POST', permission: PermissionKey, reads?: true) =>
    defineRoute({
      ...{ id: 'test.thing', method, path: '/api/v1/thing', ...(reads && { reads }) },
      access: { kind: 'tenant', permission },
      response: z.strictObject({}),
      handler: () => ({}),
    });

  it.each([
    ['names no declared permission', route('GET', 'organization.node.raed'), 'no package declares'],
    ['changes with a read permission', route('POST', 'organization.node.read'), 'reads: true'],
    ['reads with a write permission', route('GET', 'organization.node.manage'), 'only reads'],
  ])('is refused where a route %s', async (_, bad, message) => {
    await sync();
    const attempt = startApi(env(scratch.name), { log: () => undefined, routes: () => [bad] });
    await expect(attempt).rejects.toThrow(message);
  });

  const anyRoute = {
    assertServes: () => undefined,
    authorize: () => Promise.resolve({ allowed: true, reason: 'test' }),
  };

  it('takes a POST that declares that it only reads, where the policy does', async () => {
    await sync();
    const routes = () => [route('POST', 'organization.node.read', true)];
    // The interim policy gives this permission to every member and so takes no POST with it.
    await expect(startApi(env(scratch.name), { log: () => undefined, routes })).rejects.toThrow(
      'interim member permission',
    );
    const api = await startApi(env(scratch.name), {
      ...{ log: () => undefined, routes },
      ports: () => ({ policy: anyRoute }),
    });
    await api.close();
  });

  it('holds a module and a table of a test beside the catalogue', () => {
    const extra = definePermissions({ module: 'organization', entities: [] });
    expect(() => {
      assertServedPermissions([], [extra]);
    }).toThrow('Two packages declare the module organization');
  });
});

describe('a database of the version before the catalogue, with rows', () => {
  /** The migrations that `next` had at 812cae6: everything before this task. */
  const FIRST_NEW = '20261230';
  let old: ScratchDb;

  afterEach(async () => {
    await old.drop();
  });

  it('is migrated, synchronised and served', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'catalogue-upgrade-'));
    const previous: string[] = [];
    for (const root of roots) {
      const target = join(directory, root.slice(repositoryRoot.length + 1));
      await mkdir(target, { recursive: true });
      for (const name of await readdir(root)) {
        if (name < FIRST_NEW) await cp(join(root, name), join(target, name));
      }
      previous.push(target);
    }
    old = await createScratchDatabase({ migrationRoots: previous });
    await rm(directory, { recursive: true, force: true });
    scratch = old;
    superuser = await old.connect('superuser');
    await superuser.query(`
      INSERT INTO app.tenant (id, slug, name, locale, base_currency)
        VALUES ('00000000-0000-4000-8000-000000000001', 't', 'T', 'en', 'EUR');
      INSERT INTO app.org_node (tenant_id, id, type, name)
        VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), 'legal_entity', 'Root')`);
    expect(
      (await superuser.query(`SELECT to_regclass('app.permission')::text AS found`)).rows,
    ).toEqual([{ found: null }]);
    // The new code refuses the old database, then the deploy steps run.
    await expect(start(old.name)).rejects.toThrow('pnpm db:sync-catalogue');
    const applied = await migrateToLatest({ connection: owner(), roots, log: () => undefined });
    expect(applied.applied.map(({ name }) => name)).toEqual([
      '20261230100000_module.sql',
      '20261230100100_entitlement.sql',
      '20261230100200_module_state.sql',
      '20261230100300_permission.sql',
      // And those of the roles.
      '20261231010000_role.sql',
      '20261231010100_tenant_owner_guard.sql',
      '20261231010200_authz_core_module.sql',
      // And those of the operator's licence.
      '20261231020000_entitlement_operator.sql',
      '20261231020100_audit_operator.sql',
      '20261231020200_entitlement_read_only.sql',
    ]);
    await sync();
    await start(old.name);
    expect((await superuser.query('SELECT name FROM app.org_node')).rows).toEqual([
      { name: 'Root' },
    ]);
    await superuser.end();
  });
});

describe('every tenant table', () => {
  const TENANT_TABLES = `
    SELECT n.nspname || '.' || c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname NOT LIKE 'pg\\_%'
      AND (c.oid = 'app.tenant'::regclass OR EXISTS (
        SELECT FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
    ORDER BY 1`;

  it('is named by one declared entity or stands on the list with a reason', async () => {
    const database = await createScratchDatabase({ migrationRoots: roots });
    try {
      const client = await database.connect('app_owner');
      try {
        const found = async () =>
          (await client.query<{ name: string }>(TENANT_TABLES)).rows.map(({ name }) => name);
        const tables = await found();
        expect(tables).toContain('app.org_node');
        expect(undeclaredTables(tables, CATALOGUE, UNDECLARED_TABLES)).toEqual([]);
        // A table that a migration adds and nobody declares.
        await client.query('CREATE TABLE app.newcomer (tenant_id uuid NOT NULL, id uuid NOT NULL)');
        expect(undeclaredTables(await found(), CATALOGUE, UNDECLARED_TABLES)).toEqual([
          'app.newcomer is named by no entity and is not on the list',
        ]);
      } finally {
        await client.end();
      }
    } finally {
      await database.drop();
    }
  });
});
