/** `migrate` mode: the runner of packages/db, as the owner. It opens no `Db`. */
import { loadConfig } from '@aibos/config';
import { findMigrationRoots, migrateToLatest } from '@aibos/db/migrate';
import { resolve } from 'node:path';
import { MigrateEnv } from './config.ts';

const repositoryRoot = resolve(import.meta.dirname, '../../..');

export async function migrate(
  env: Readonly<Record<string, string | undefined>>,
  log: (line: string) => void,
): Promise<void> {
  const config = loadConfig(MigrateEnv, env);
  const { applied } = await migrateToLatest({
    connection: {
      host: config.DB_HOST,
      port: config.DB_PORT,
      database: config.DB_NAME,
      user: config.DB_OWNER_USER,
      password: config.DB_OWNER_PASSWORD.reveal(),
    },
    roots: await findMigrationRoots(repositoryRoot),
    log,
  });
  if (applied.length === 0) log('nothing to apply');
}
