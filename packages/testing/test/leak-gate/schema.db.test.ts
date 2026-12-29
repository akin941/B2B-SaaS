/** The gate itself: the database built from every real migration has no violation. */
import { findMigrationRoots } from '@aibos/db/migrate';
import { repositoryRoot } from '@aibos/db/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALLOWLIST, MIN_TENANT_TABLES } from '../../src/leak-gate/allowlist.ts';
import { migratedDatabase, type Database } from './database.ts';

let database: Database;

beforeAll(async () => {
  database = await migratedDatabase(await findMigrationRoots(repositoryRoot));
});

afterAll(async () => {
  await database.dispose();
});

describe('the migrated schema', () => {
  it('has no catalog leak and at least MIN_TENANT_TABLES tenant tables', async () => {
    const { tenantTables, violations } = await database.audit(ALLOWLIST, MIN_TENANT_TABLES);
    expect(violations).toEqual([]);
    expect(tenantTables.length).toBeGreaterThanOrEqual(MIN_TENANT_TABLES);
  });

  it('holds none of the sample tables', async () => {
    const { rows } = await database.owner.query(
      `SELECT relname FROM pg_catalog.pg_class WHERE relname LIKE 'leak\\_sample%'`,
    );
    expect(rows).toEqual([]);
  });
});
