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

// The migration check connects the runner to its scratch databases.
export { localConnection, localEnv, repositoryRoot } from '../local-env.ts';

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

/** Runs `work`, then `dispose`; a failing dispose never hides why the work failed. */
export async function disposedAfter<T>(
  work: () => Promise<T>,
  dispose: () => Promise<void>,
): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
  await dispose();
  return result;
}

const STALE_AFTER_SECONDS = 60 * 60;
/**
 * A template waits for its copies with nothing connected to it, for as long as its run goes on: a
 * watch session can be that all day.
 */
const TEMPLATE_STALE_AFTER_SECONDS = 24 * 60 * 60;
/** The two forms of a generated name. Nothing else may be swept or copied. */
const SCRATCH_NAME = /^scratch_(\d{10})_[0-9a-f]{16}$/;
const TEMPLATE_NAME = /^scratch_template_(\d{10})_[0-9a-f]{16}$/;

/** Drops what an interrupted run left behind. One still in use refuses, and stays. */
async function sweep(admin: pg.ClientConfig): Promise<void> {
  const client = await connected(admin);
  try {
    const { rows } = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_catalog.pg_database',
    );
    const now = Date.now() / 1000;
    for (const { datname } of rows) {
      const template = TEMPLATE_NAME.exec(datname)?.[1];
      const created = template ?? SCRATCH_NAME.exec(datname)?.[1];
      const limit = template === undefined ? STALE_AFTER_SECONDS : TEMPLATE_STALE_AFTER_SECONDS;
      if (created === undefined || now - Number(created) < limit) continue;
      // Another run may be sweeping the same one.
      await client.query(`DROP DATABASE IF EXISTS ${datname}`).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}

/** Privileges on the database itself, which `CREATE DATABASE … TEMPLATE` does not copy. */
const databasePrivileges = (name: string): string => `
REVOKE TEMPORARY ON DATABASE ${name} FROM PUBLIC;
GRANT CREATE, TEMPORARY ON DATABASE ${name} TO app_owner`;

export async function createScratchDatabase(
  options: {
    migrationRoots?: string[];
    /** Copy this scratch database instead, as it is; nothing may be connected to it. */
    template?: Pick<ScratchDb, 'name'>;
    /** Made to be copied: the sweep leaves it for a day instead of an hour. */
    asTemplate?: boolean;
  } = {},
): Promise<ScratchDb> {
  const { template, asTemplate = false } = options;
  // It becomes part of a superuser's statement, and may come from the environment.
  if (template && !SCRATCH_NAME.test(template.name) && !TEMPLATE_NAME.test(template.name)) {
    throw new ScratchRefusedError('Only a generated scratch database can be a template');
  }
  const env = localEnv();
  assertScratchAllowed(env);
  const seconds = String(Math.floor(Date.now() / 1000));
  const prefix = asTemplate ? 'scratch_template' : 'scratch';
  const name = `${prefix}_${seconds}_${randomBytes(8).toString('hex')}`;
  const admin = localConnection({ role: 'superuser', database: 'postgres' }, env);
  const scratch: ScratchDb = {
    name,
    connect: async (role, via = 'direct') =>
      connected(localConnection({ role, via, database: name }, env)),
    drop: () => run(admin, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  };

  await sweep(admin);
  const source = template ? ` TEMPLATE ${pg.escapeIdentifier(template.name)}` : '';
  await run(admin, `CREATE DATABASE ${name}${source}`);
  try {
    if (template) {
      await run(admin, databasePrivileges(name));
      return scratch;
    }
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
    await scratch.drop().catch(() => undefined);
    throw error;
  }
  return scratch;
}

/**
 * One transaction of the schema's owner that names a tenant and, unless `null`, an actor: what the
 * policies of the owner look at. For tests of those policies; the command of a deployment opens
 * its own (`withOperatorTransaction`), which also holds the lock of the migration runner.
 */
export async function ownerTransaction<T>(
  database: ScratchDb,
  context: { readonly tenantId: string; readonly actorId: string | null },
  work: (tx: {
    readonly tenantId: string;
    query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  }) => Promise<T>,
): Promise<T> {
  const client = await database.connect('app_owner');
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [context.tenantId]);
    if (context.actorId !== null) {
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [context.actorId]);
    }
    const result = await work({
      tenantId: context.tenantId,
      query: (text, values) => client.query(text, values),
    });
    await client.query('COMMIT');
    return result;
  } finally {
    // Ending the session rolls back what was not committed.
    await client.end();
  }
}
