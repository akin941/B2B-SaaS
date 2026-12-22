/**
 * Throwaway databases for tests and for the migration check. Creating one needs the bootstrap
 * superuser (no application role may have CREATEDB), so this works only against a local or CI
 * Compose database.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import {
  composeDirectory,
  composeProject,
  databaseHost,
  localConnection,
  localEnv,
  type Env,
  type LocalRole,
} from '../local-env.ts';
import { migrateToLatest } from '../migrate/index.ts';

export interface ScratchDb {
  name: string;
  connect(role: LocalRole, via?: 'direct' | 'pooler'): Promise<pg.Client>;
  drop(): Promise<void>;
}

export class ScratchRefusedError extends Error {
  override readonly name = 'ScratchRefusedError';
}

export function assertScratchAllowed(env: Env): void {
  const host = databaseHost(env);
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new ScratchRefusedError(`Scratch databases need a loopback host, not "${host}"`);
  }
  const project = composeProject(env);
  if (!/-(dev|ci)$/.test(project)) {
    throw new ScratchRefusedError(
      `Scratch databases need a Compose project ending in -dev or -ci, not "${project}"`,
    );
  }
}

async function connected(config: pg.ClientConfig): Promise<pg.Client> {
  const client = new pg.Client(config);
  // Dropping the database terminates whatever is still connected to it.
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

async function run(config: pg.ClientConfig, statements: string): Promise<void> {
  const client = await connected(config);
  try {
    await client.query(statements);
  } finally {
    await client.end();
  }
}

export async function createScratchDatabase(
  options: { migrationRoots?: string[] } = {},
): Promise<ScratchDb> {
  const env = localEnv();
  assertScratchAllowed(env);
  const name = `scratch_${randomBytes(8).toString('hex')}`;
  const admin = localConnection({ role: 'superuser', database: 'postgres' }, env);
  const scratch: ScratchDb = {
    name,
    connect: async (role, via = 'direct') =>
      connected(localConnection({ role, via, database: name }, env)),
    drop: () => run(admin, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  };

  await run(admin, `CREATE DATABASE ${name}`);
  try {
    // The very file the Compose database is initialised with.
    const bootstrap = resolve(composeDirectory, 'initdb/per-database/database.sql');
    await run(
      localConnection({ role: 'superuser', database: name }, env),
      await readFile(bootstrap, 'utf8'),
    );
    const roots = options.migrationRoots ?? [];
    if (roots.length > 0) {
      const connection = localConnection({ role: 'app_owner', database: name }, env);
      await migrateToLatest({ connection, roots, log: () => undefined });
    }
  } catch (error) {
    await scratch.drop();
    throw error;
  }
  return scratch;
}
