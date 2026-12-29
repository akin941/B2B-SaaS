/**
 * `pnpm db:sync-catalogue`, after `pnpm db:migrate`: writes the permission catalogue of the code
 * into the Compose database.
 */
import { writeCatalogue } from '../../apps/server/src/sync-catalogue.ts';
import { localConnection } from '../../packages/db/src/local-env.ts';

const log = (line: string) => {
  console.log(`db:sync-catalogue: ${line}`);
};

try {
  await writeCatalogue(localConnection({ role: 'app_owner' }), log);
} catch (error) {
  // The message only: a driver error object also carries statements and row values.
  console.error(`db:sync-catalogue: failed: ${error instanceof Error ? error.message : 'unknown'}`);
  process.exitCode = 1;
}
