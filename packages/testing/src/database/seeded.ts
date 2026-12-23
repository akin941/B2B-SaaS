/**
 * A database of its own with every real migration and the seeded fixture, for a test file. With
 * `seeded-setup.ts` as Vitest `globalSetup` the run builds one template and each file copies it;
 * without it each file builds its own.
 */
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, repositoryRoot, type ScratchDb } from '@aibos/db/test-support';
import { seedDatabase } from '../fixture/seed-database.ts';
import { buildTwoTenantFixture } from '../fixture/generator.ts';
import type { TwoTenantFixture } from '../fixture/model.ts';
import { openGates, type Gates } from './gates.ts';

/** Where the global setup leaves the name of the run's template for the test files. */
export const TEMPLATE_VARIABLE = 'AIBOS_SEEDED_TEMPLATE';

/** Migrated as the owner, seeded through the two gates. Nothing stays connected to it. */
export async function createSeededTemplate(): Promise<ScratchDb> {
  const scratch = await createScratchDatabase({
    asTemplate: true,
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  try {
    // Straight to PostgreSQL: PgBouncer would keep connections to a database that is to be copied.
    const gates = await openGates(scratch.name, 'direct');
    try {
      await seedDatabase(gates);
    } finally {
      await gates.close();
    }
  } catch (error) {
    await scratch.drop().catch(() => undefined);
    throw error;
  }
  return scratch;
}

/** The two gates and what is in the database. No owner or superuser connection is handed out. */
export interface SeededDatabase extends Gates {
  readonly databaseName: string;
  readonly fixture: TwoTenantFixture;
  /** Closes both gates and drops the database. */
  close(): Promise<void>;
}

export async function withSeededDatabase(): Promise<SeededDatabase> {
  const named = process.env[TEMPLATE_VARIABLE];
  const own = named === undefined ? await createSeededTemplate() : undefined;
  try {
    const scratch = await createScratchDatabase({ template: { name: named ?? own?.name ?? '' } });
    const gates = await openGates(scratch.name, 'pooler').catch(async (error: unknown) => {
      await scratch.drop().catch(() => undefined);
      throw error;
    });
    return {
      db: gates.db,
      authDb: gates.authDb,
      databaseName: scratch.name,
      fixture: buildTwoTenantFixture(),
      close: async () => {
        try {
          await gates.close();
        } finally {
          await scratch.drop();
        }
      },
    };
  } finally {
    await own?.drop();
  }
}
