/**
 * `sync-catalogue` mode: at deploy, after the migrations and before the processes start. As the
 * owner of the schema: it runs at the same step, with the same secret, as the migrations, which can
 * rewrite these tables anyway, and no application role ever writes the catalogue.
 */
import {
  CatalogueError,
  syncCatalogue,
  SYSTEM_PRESETS,
  type Catalogue,
  type Preset,
} from '@aibos/authz';
import { loadConfig } from '@aibos/config';
import { withOwnerTransaction } from '@aibos/db/migrate';
import { CATALOGUE } from './catalogue.ts';
import { MigrateEnv } from './config.ts';

/** `connection`: `app_owner`, straight to PostgreSQL. */
export async function writeCatalogue(
  connection: Parameters<typeof withOwnerTransaction>[0],
  log: (line: string) => void,
  catalogue: Catalogue = CATALOGUE,
  options: Parameters<typeof withOwnerTransaction>[2] = {},
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Promise<void> {
  const done = await withOwnerTransaction(
    connection,
    (tx) => syncCatalogue(tx, catalogue, presets),
    options,
  ).catch((error: unknown) => {
    // No such table.
    if ((error as { code?: unknown } | null)?.code !== '42P01') throw error;
    throw new CatalogueError('The catalogue has no tables yet: run the migrations first');
  });
  // After the commit: a line that is printed has happened.
  for (const line of done) log(line);
  if (done.length === 0) log('the catalogue is up to date');
}

export async function syncCatalogueMode(
  env: Readonly<Record<string, string | undefined>>,
  log: (line: string) => void,
): Promise<void> {
  const config = loadConfig(MigrateEnv, env);
  await writeCatalogue(
    {
      host: config.DB_HOST,
      port: config.DB_PORT,
      database: config.DB_NAME,
      user: config.DB_OWNER_USER,
      password: config.DB_OWNER_PASSWORD.reveal(),
    },
    log,
  );
}
