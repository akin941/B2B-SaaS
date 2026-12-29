/** What `pnpm db:seed` does (scripts/dev/seed.ts). */
import { UserId } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import { assertScratchAllowed, localEnv, ScratchRefusedError } from '@aibos/db/test-support';
import { openGates } from './database/gates.ts';
import {
  isNotMigrated,
  SEED_REMEDY,
  SeedFailedError,
  SeedRefusedError,
} from './fixture/db-sink.ts';
import { seedDatabase } from './fixture/seed-database.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** Whoever has just been seeded, and the gate they were written through. */
export interface SeededPeople {
  readonly authDb: AuthDb;
  readonly users: readonly { readonly id: UserId; readonly email: string }[];
}

/**
 * Seeds the Compose database with the two fixture tenants and, when done, prints their slugs and the
 * fixture's (synthetic) addresses and nothing else. Refuses, before it reads a secret or connects, unless the host is loopback
 * and the Compose project ends in `-dev` or `-ci`; and refuses a database that holds any person or a
 * fixture tenant. Gap: a database that holds only tenants without persons, under other ids and
 * slugs, is not detected; acceptable for a command that runs against such a database alone.
 *
 * `env` is what `localEnv` reads unless given. `database` names another database of the same
 * cluster, for the tests. `then` runs once everything is written, and not after a refusal; when it
 * fails the database counts as partly seeded.
 */
export async function runSeed(
  env: Env = localEnv(),
  print: (line: string) => void,
  database?: string,
  then?: (people: SeededPeople, env: Env) => Promise<void>,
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
    const people = users.map(({ id, email }) => ({ id: UserId.parse(id), email }));
    await then?.({ authDb: gates.authDb, users: people }, env).catch((error: unknown) => {
      // The kind alone: the message of a driver may quote values.
      const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
      const why = [name, code].filter((part) => typeof part === 'string').join(' ');
      throw new SeedFailedError(
        `The persons are there, but not all have a password (${why || 'unknown'}). ${SEED_REMEDY}`,
        { cause: error },
      );
    });
    for (const { slug } of tenants) print(`db:seed: tenant ${slug}`);
    for (const { email } of users) print(`db:seed: user ${email}`);
  } finally {
    await gates.close();
  }
}
