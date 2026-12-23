/**
 * The migrations that add the "nothing active below an archived node" keys, on a database of the
 * version before them that already holds rows: rows that break a key stop them.
 */
import { newId } from '@aibos/contracts';
import { findMigrationRoots, migrateToLatest } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The first of the migrations under test: everything older is the previous version. */
const FIRST = '20261224110000';
const TABLES = ['app.membership', 'app.org_node'];

const previous = mkdtempSync(join(tmpdir(), 'previous-version-'));
beforeAll(async () => {
  for (const root of await findMigrationRoots(repositoryRoot)) {
    for (const name of readdirSync(root).filter((file) => file < FIRST)) {
      copyFileSync(join(root, name), join(previous, name));
    }
  }
});
afterAll(() => {
  rmSync(previous, { recursive: true, force: true });
});

type Client = Awaited<ReturnType<ScratchDb['connect']>>;

/** The previous version with a tenant, its legal entity and one person; `fill` adds to it. */
async function upgraded(
  fill: (client: Client, tenant: string, root: string, user: string) => Promise<void>,
  judge: (migrate: () => Promise<unknown>, client: Client) => Promise<void>,
): Promise<void> {
  const scratch = await createScratchDatabase({ migrationRoots: [previous] });
  const client = await scratch.connect('superuser');
  try {
    const [tenant, root, user] = [newId(), newId(), newId()];
    await client.query(
      `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
       VALUES ($1, 'upgrade', 'T', 'en', 'EUR')`,
      [tenant],
    );
    await client.query(
      `INSERT INTO app.org_node (tenant_id, id, type, name) VALUES ($1, $2, 'legal_entity', 'r')`,
      [tenant, root],
    );
    await client.query(
      `INSERT INTO app.app_user (id, email, display_name)
       VALUES ($1, 'upgrade@example.test', 'Synthetic Person')`,
      [user],
    );
    await fill(client, tenant, root, user);
    const connection = localConnection({ role: 'app_owner', database: scratch.name });
    const roots = await findMigrationRoots(repositoryRoot);
    await judge(() => migrateToLatest({ connection, roots, log: () => undefined }), client);
  } finally {
    await client.end();
    await scratch.drop();
  }
}

const node = (
  client: Client,
  tenant: string,
  parent: string,
  status: 'active' | 'archived',
  id = newId(),
) =>
  client.query(
    `INSERT INTO app.org_node (tenant_id, id, type, name, status, parent_id, parent_type)
     VALUES ($1, $2, 'branch', $5, $3, $4, 'legal_entity')`,
    [tenant, id, status, parent, `b ${id}`],
  );
const member = (client: Client, tenant: string, user: string, home: string, status = 'active') =>
  client.query(
    `INSERT INTO app.membership (tenant_id, id, user_id, type, status, home_node_id)
     VALUES ($1, $2, $3, 'internal', $4, $5)`,
    [tenant, newId(), user, status, home],
  );

/** Refused, and the database is as the previous version left it. */
async function stops(migrate: () => Promise<unknown>, client: Client): Promise<void> {
  await expect(migrate()).rejects.toMatchObject({
    name: 'MigrationError',
    message: expect.stringMatching(/nothing was applied: SQLSTATE 23503/) as string,
  });
  const { rows } = await client.query(
    `SELECT name FROM migrations.kysely_migration WHERE name >= $1
     UNION ALL SELECT attname FROM pg_attribute
     WHERE attrelid = 'app.org_node'::regclass AND attname = 'is_active'`,
    [FIRST],
  );
  expect(rows).toEqual([]);
}

describe('the keys of an active node and an active home, added to filled tables', () => {
  it('stop at an active child below an archived parent', async () => {
    await upgraded(async (client, tenant, root) => {
      await client.query(`UPDATE app.org_node SET status = 'archived' WHERE id = $1`, [root]);
      await node(client, tenant, root, 'active');
    }, stops);
  });

  it('stop at an active member at home on an archived node', async () => {
    await upgraded(async (client, tenant, root, user) => {
      const closed = newId();
      await node(client, tenant, root, 'archived', closed);
      await member(client, tenant, user, closed);
    }, stops);
  });

  it('apply to rows that keep them, and leave row-level security forced', async () => {
    await upgraded(
      async (client, tenant, root, user) => {
        const closed = newId();
        await node(client, tenant, root, 'archived', closed);
        await node(client, tenant, root, 'active');
        await member(client, tenant, user, closed, 'inactive');
      },
      async (migrate, client) => {
        await migrate();
        const { rows } = await client.query(
          `SELECT oid::regclass::text AS name, relrowsecurity AS on, relforcerowsecurity AS forced
           FROM pg_class WHERE oid = ANY ($1::regclass[]) ORDER BY 1`,
          [TABLES],
        );
        expect(rows).toEqual(TABLES.map((name) => ({ name, on: true, forced: true })));
      },
    );
  });
});
