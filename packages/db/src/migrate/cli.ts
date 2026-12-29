/**
 * `pnpm db:migrate [--verbose]`: applies the repository's migrations to the Compose database.
 * `--verbose` adds the server's error text, which can quote values, to a failure.
 */
import { localConnection, repositoryRoot } from '../local-env.ts';
import { findMigrationRoots } from './discover.ts';
import { migrateToLatest } from './run.ts';

const log = (line: string) => {
  console.log(`db:migrate: ${line}`);
};

try {
  const { applied } = await migrateToLatest({
    connection: localConnection({ role: 'app_owner' }),
    roots: await findMigrationRoots(repositoryRoot),
    log,
    verbose: process.argv.includes('--verbose'),
  });
  if (applied.length === 0) log('nothing to apply');
} catch (error) {
  // The message only: a driver error object also carries statements and row values.
  console.error(`db:migrate: failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
