/**
 * The roles come to a database of the version before them that holds rows; and a later migration
 * that takes a permission away decides about its grants.
 */
import { SYSTEM_PRESETS } from '@aibos/authz';
import { newId } from '@aibos/contracts';
import { findMigrationRoots, migrateToLatest } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeCatalogue } from '../src/sync-catalogue.ts';

/** The first of the migrations of the roles: everything older is the previous version. */
const FIRST = '20261231010000';
const previous = mkdtempSync(join(tmpdir(), 'before-roles-'));
const added = mkdtempSync(join(tmpdir(), 'moves-grants-'));
let roots: string[];

beforeAll(async () => {
  roots = await findMigrationRoots(repositoryRoot);
  for (const root of roots) {
    for (const name of readdirSync(root).filter((file) => file < FIRST)) {
      copyFileSync(join(root, name), join(previous, name));
    }
  }
});
afterAll(() => {
  rmSync(previous, { recursive: true, force: true });
  rmSync(added, { recursive: true, force: true });
});

const owner = (scratch: ScratchDb) =>
  localConnection({ role: 'app_owner', database: scratch.name });
const migrate = (scratch: ScratchDb, from: string[]) =>
  migrateToLatest({ connection: owner(scratch), roots: from, log: () => undefined });
const sync = async (scratch: ScratchDb): Promise<string[]> => {
  const lines: string[] = [];
  await writeCatalogue(owner(scratch), (line) => lines.push(line));
  return lines;
};

describe('a database of the version before the roles, with rows', () => {
  it('upgrades, gets the preset roles, and changes nothing that it held', async () => {
    const scratch = await createScratchDatabase({ migrationRoots: [previous] });
    const client = await scratch.connect('superuser');
    try {
      const [tenant, node, user, member] = [newId(), newId(), newId(), newId()];
      // What the synchronisation of the previous version had written, as far as it matters.
      await client.query(`
        INSERT INTO app.module (key, kind) VALUES
          ('platform', 'core'), ('organization', 'core'), ('identity', 'core'), ('audit', 'core')`);
      await client.query(
        `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
         VALUES ($1, 'upgrade', 'T', 'en', 'EUR')`,
        [tenant],
      );
      await client.query(
        `INSERT INTO app.org_node (tenant_id, id, type, name) VALUES ($1, $2, 'legal_entity', 'r')`,
        [tenant, node],
      );
      await client.query(
        `INSERT INTO app.app_user (id, email, display_name)
         VALUES ($1, 'upgrade@example.test', 'Synthetic Person')`,
        [user],
      );
      await client.query(
        `INSERT INTO app.membership (tenant_id, id, user_id, type, home_node_id)
         VALUES ($1, $2, $3, 'internal', $4)`,
        [tenant, member, user, node],
      );
      const rows = async (): Promise<unknown[]> =>
        (
          await client.query(
            `SELECT to_jsonb(t)::text AS row FROM app.tenant AS t
             UNION ALL SELECT to_jsonb(n)::text FROM app.org_node AS n
             UNION ALL SELECT to_jsonb(m)::text FROM app.membership AS m ORDER BY 1`,
          )
        ).rows as unknown[];
      const before = await rows();

      await migrate(scratch, roots);
      const lines = await sync(scratch);
      expect(lines).toContain('added core module authz');
      for (const { key } of SYSTEM_PRESETS) {
        expect(lines).toContain(`added preset role ${key} in 1 tenant(s)`);
      }
      expect(await rows()).toEqual(before);
      expect((await client.query('SELECT 1 FROM app.role_assignment')).rows).toEqual([]);
      // The new trigger of the membership leaves one who holds nothing alone.
      await client.query(`UPDATE app.membership SET status = 'inactive' WHERE id = $1`, [member]);
    } finally {
      await client.end();
      await scratch.drop();
    }
  });
});

/** A tenant with a role of its own that holds `organization.node.manage`; the database at head. */
async function withGrant(
  work: (scratch: ScratchDb, grants: () => Promise<unknown[]>) => Promise<void>,
) {
  const scratch = await createScratchDatabase({ migrationRoots: roots });
  const client = await scratch.connect('superuser');
  try {
    await sync(scratch);
    const [tenant, role] = [newId(), newId()];
    await client.query(
      `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
       VALUES ($1, 'moves', 'T', 'en', 'EUR')`,
      [tenant],
    );
    await client.query(`INSERT INTO app.role (tenant_id, id, name) VALUES ($1, $2, 'Own')`, [
      tenant,
      role,
    ]);
    await client.query(
      `INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
       VALUES ($1, gen_random_uuid(), $2, 'organization.node.manage', 'organization')`,
      [tenant, role],
    );
    await work(
      scratch,
      async (): Promise<unknown[]> =>
        (
          await client.query(
            `SELECT permission_key FROM app.role_grant WHERE role_id = $1 ORDER BY 1`,
            [role],
          )
        ).rows as unknown[],
    );
  } finally {
    await client.end();
    await scratch.drop();
  }
}

const RENAME = resolve(repositoryRoot, 'packages/testing/fixtures/catalogue-rename');
const EDIT = { permission_key: 'organization.node.edit' };

describe('a migration that removes a permission', () => {
  it('removes its grants, as the example does', async () => {
    await withGrant(async (scratch, grants) => {
      await migrate(scratch, [...roots, RENAME]);
      expect(await grants()).toEqual([]);
    });
  });

  /** docs/security/PERMISSION_CATALOGUE.md: moving the grants to the new name instead. */
  const moving = (lifted: boolean) => `
    INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
      VALUES ('organization.node.edit', 'organization', 'node', 'edit', 'write',
              ARRAY['organization'], 'Change organization nodes');
    ${lifted ? 'ALTER TABLE app.role_grant NO FORCE ROW LEVEL SECURITY;' : ''}
    INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
      SELECT tenant_id, uuidv7(), role_id, 'organization.node.edit', scope FROM app.role_grant
      WHERE permission_key = 'organization.node.manage';
    DELETE FROM app.role_grant WHERE permission_key = 'organization.node.manage';
    ${lifted ? 'ALTER TABLE app.role_grant FORCE ROW LEVEL SECURITY;' : ''}
    UPDATE app.permission SET removed_at = now() WHERE key = 'organization.node.manage';
  `;

  it.each([
    ['moves them where it lifts forced row-level security', true, [EDIT]],
    // The trap: the owner sees no row of a tenant, and nothing says so.
    ['moves nothing where it does not', false, [{ permission_key: 'organization.node.manage' }]],
  ])('%s', async (_, lifted, expected) => {
    await withGrant(async (scratch, grants) => {
      writeFileSync(join(added, '20261231100000_move_grants.sql'), moving(lifted));
      await migrate(scratch, [...roots, added]);
      expect(await grants()).toEqual(expected);
    });
  });
});

/** The statement block of the document after the marker, exactly as it stands there. */
function documented(marker: string): string {
  const text = readFileSync(
    resolve(repositoryRoot, 'docs/security/PERMISSION_CATALOGUE.md'),
    'utf8',
  );
  const after = text.split(`<!-- ${marker} -->`)[1] ?? '';
  const block = /^\s*```sql\n([\s\S]*?)\n\s*```/.exec(after)?.[1];
  if (!block) throw new Error(`no statements after the marker ${marker}`);
  return block;
}

describe('a preset that loses a permission', () => {
  const directory = mkdtempSync(join(tmpdir(), 'preset-loses-'));
  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('loses it in every tenant by the documented migration, and nothing else does', async () => {
    const scratch = await createScratchDatabase({ migrationRoots: roots });
    const client = await scratch.connect('superuser');
    try {
      const [first, second, own] = [newId(), newId(), newId()];
      for (const tenant of [first, second]) {
        await client.query(
          `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
           VALUES ($1::uuid, $1::text, 'T', 'en', 'EUR')`,
          [tenant],
        );
      }
      await sync(scratch);
      // A role of a tenant's own with the same permission: not the preset's to take from.
      await client.query(`INSERT INTO app.role (tenant_id, id, name) VALUES ($1, $2, 'Own')`, [
        first,
        own,
      ]);
      await client.query(
        `INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
         VALUES ($1, gen_random_uuid(), $2, 'organization.node.manage', 'organization')`,
        [first, own],
      );
      const holders = async (): Promise<unknown[]> =>
        (
          await client.query(
            `SELECT coalesce(r.preset_key, r.name) AS role, count(*)::int AS tenants
             FROM app.role_grant AS g
             JOIN app.role AS r ON r.tenant_id = g.tenant_id AND r.id = g.role_id
             WHERE g.permission_key = 'organization.node.manage' GROUP BY 1 ORDER BY 1`,
          )
        ).rows as unknown[];
      expect(await holders()).toEqual([
        { role: 'Own', tenants: 1 },
        { role: 'manager', tenants: 2 },
        { role: 'owner', tenants: 2 },
      ]);
      writeFileSync(
        join(directory, '20261231100000_manager_loses.sql'),
        documented('sql: a preset loses a permission'),
      );
      await migrate(scratch, [...roots, directory]);
      expect(await holders()).toEqual([
        { role: 'Own', tenants: 1 },
        { role: 'owner', tenants: 2 },
      ]);
      const { rows } = await client.query(
        `SELECT 1 FROM pg_class WHERE relnamespace = 'app'::regnamespace
           AND relrowsecurity AND NOT relforcerowsecurity`,
      );
      expect(rows).toEqual([]);
    } finally {
      await client.end();
      await scratch.drop();
    }
  });
});
