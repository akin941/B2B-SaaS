/** What `pnpm db:seed` does (seed-cli.ts). */
import { assertScratchAllowed, ScratchRefusedError } from '@aibos/db/test-support';
import { openGates } from './database/gates.ts';
import {
  isNotMigrated,
  SEED_REMEDY,
  SeedFailedError,
  SeedRefusedError,
} from './fixture/db-sink.ts';
import { seedDatabase } from './fixture/seed-database.ts';

/**
 * Seeds the Compose database with the two fixture tenants and, when done, prints their slugs and the
 * fixture's (synthetic) addresses and nothing else. Refuses, before it reads a secret or connects, unless the host is loopback
 * and the Compose project ends in `-dev` or `-ci`; and refuses a database that holds any person or a
 * fixture tenant. Gap: a database that holds only tenants without persons, under other ids and
 * slugs, is not detected; acceptable for a command that runs against such a database alone.
 *
 * `database` names another database of the same cluster, for the tests.
 */
export async function runSeed(
  env: Readonly<Record<string, string | undefined>>,
  print: (line: string) => void,
  database?: string,
): Promise<void> {
  try {
    assertScratchAllowed(env);
  } catch (error) {
    if (!(error instanceof ScratchRefusedError)) throw error;
    throw new SeedRefusedError(
      'db:seed runs only against a loopback host and a Compose project ending in -dev or -ci: ' +
        error.message,
    );
  }
  const gates = await openGates(database, 'pooler', env);
  try {
    const { tenants, users } = await seedDatabase(gates).catch((error: unknown) => {
      if (isNotMigrated(error)) {
        throw new Error('The database is not migrated: run `pnpm db:migrate` first.', {
          cause: error,
        });
      }
      // Only a failed write can have left something behind. A refusal says the remedy itself.
      if (error instanceof SeedFailedError) {
        throw new Error(`${error.message}. ${SEED_REMEDY}`, { cause: error });
      }
      throw error;
    });
    for (const { slug } of tenants) print(`db:seed: tenant ${slug}`);
    for (const { email } of users) print(`db:seed: user ${email}`);
  } finally {
    await gates.close();
  }
}
