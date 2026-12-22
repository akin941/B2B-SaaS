/**
 * Applies the pending migrations as `app_owner`, all in one transaction. Kysely's Migrator does
 * the migrating; this adds the role check, the file hashes and a transaction no file can leave.
 *
 * Connect straight to PostgreSQL, never through PgBouncer: the locks taken here are session-level
 * advisory locks, which transaction pooling breaks.
 */
import { randomBytes } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';
import pg from 'pg';
import { discoverMigrations, type MigrationFile } from './discover.ts';
import { MigrationError } from './error.ts';

export interface MigrateOptions {
  connection: pg.ClientConfig;
  roots: string[];
  log: (line: string) => void;
}

export interface MigrationResult {
  applied: { name: string; durationMs: number }[];
}

/** Held for the whole run, so that a second runner reads the journal only after the first. */
const LOCK_KEY = '4207849130077';

const JOURNAL = `
CREATE SCHEMA IF NOT EXISTS migrations;
CREATE TABLE IF NOT EXISTS migrations.file_hash (name text PRIMARY KEY, sha256 text NOT NULL);
`;

/** Settings stored on roles and databases; they outlive the session and reach the application. */
const STORED_SETTINGS = `
SELECT coalesce(pg_catalog.string_agg(
         pg_catalog.format('%s %s %s', setrole, setdatabase, setconfig), ';'
         ORDER BY setrole, setdatabase), '') AS settings
FROM pg_catalog.pg_db_role_setting`;

/** Application roles that hold any privilege on the journal. */
const JOURNAL_GRANTEES = `
SELECT r.rolname FROM pg_catalog.pg_roles r
WHERE r.rolname IN ('app_runtime', 'app_auth') AND (
  pg_catalog.has_schema_privilege(r.oid, 'migrations', 'USAGE, CREATE')
  OR EXISTS (
    SELECT FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'migrations'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
      AND (pg_catalog.has_table_privilege(r.oid, c.oid,
             'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        OR pg_catalog.has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
  )
)`;

async function assertOwnerRole(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ ok: boolean; current: string; session: string }>(
    `SELECT current_user = 'app_owner' AND session_user = 'app_owner'
              AND NOT rolsuper AND NOT rolbypassrls AS ok,
            current_user::text AS current, session_user::text AS session
     FROM pg_catalog.pg_roles WHERE rolname = current_user`,
  );
  const [row] = rows;
  if (!row?.ok) {
    throw new MigrationError(
      'wrong-role',
      `Migrations run only as app_owner, without superuser or BYPASSRLS; connected as ` +
        `"${row?.current ?? '?'}" (login "${row?.session ?? '?'}")`,
    );
  }
}

/** Throws unless every applied file is still here, unchanged, and every new one comes after. */
async function verifyJournal(client: pg.Client, files: MigrationFile[]): Promise<void> {
  const exists = await client.query<{ found: boolean }>(
    `SELECT pg_catalog.to_regclass('migrations.kysely_migration') IS NOT NULL AS found`,
  );
  const journal = exists.rows[0]?.found
    ? (await client.query<{ name: string }>('SELECT name FROM migrations.kysely_migration')).rows
    : [];
  const { rows: hashes } = await client.query<{ name: string; sha256: string }>(
    'SELECT name, sha256 FROM migrations.file_hash',
  );
  const recorded = new Map(hashes.map((row) => [row.name, row.sha256]));
  const applied = journal.map((row) => row.name).sort();
  if (applied.length !== recorded.size || applied.some((name) => !recorded.has(name))) {
    throw new MigrationError('journal', 'The journal and the recorded file hashes disagree');
  }
  const byName = new Map(files.map((file) => [file.name, file]));
  for (const name of applied) {
    const file = byName.get(name);
    if (!file) throw new MigrationError('missing', `Applied migration is missing: ${name}`);
    if (file.sha256 !== recorded.get(name)) {
      throw new MigrationError('edited', `Applied migration was edited: ${name}`);
    }
  }
  const latest = applied.at(-1);
  const early = files.find((file) => !recorded.has(file.name) && file.name < (latest ?? ''));
  if (early) {
    throw new MigrationError(
      'out-of-order',
      `Pending migration ${early.name} is older than the applied ${String(latest)}`,
    );
  }
}

/**
 * PL/pgSQL's EXECUTE refuses BEGIN, COMMIT, ROLLBACK and savepoints, whatever way they are
 * written, so the server itself keeps the file inside the runner's transaction.
 */
function enclosed(script: string): string {
  const tag = () => `$m${randomBytes(12).toString('hex')}$`;
  const [block, body] = [tag(), tag()];
  return `DO ${block} BEGIN EXECUTE ${body}${script}\n${body}; END ${block}`;
}

function describe(error: unknown): string {
  const { message, code } = error as { message?: string; code?: string };
  const transaction = code === '2D000' || /transaction commands/.test(message ?? '');
  const hint = transaction
    ? ' (BEGIN, COMMIT and ROLLBACK are not allowed in a migration: the runner owns the transaction)'
    : '';
  return `${message ?? String(error)}${code === undefined ? '' : ` [${code}]`}${hint}`;
}

export async function migrateToLatest({
  connection,
  roots,
  log,
}: MigrateOptions): Promise<MigrationResult> {
  const files = await discoverMigrations(roots);
  const lock = new pg.Client(connection);
  // A dropped connection surfaces on the next query; without a listener it would end the process.
  lock.on('error', () => undefined);
  await lock.connect();
  try {
    await assertOwnerRole(lock);
    await lock.query('SELECT pg_catalog.pg_advisory_lock($1)', [LOCK_KEY]);
    await lock.query(JOURNAL);
    await verifyJournal(lock, files);
    return await apply(connection, files, log);
  } finally {
    // Ending the session releases the lock.
    await lock.end();
  }
}

async function apply(
  connection: pg.ClientConfig,
  files: MigrationFile[],
  log: (line: string) => void,
): Promise<MigrationResult> {
  const pool = new pg.Pool({ ...connection, max: 1 });
  pool.on('error', () => undefined);
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
  const applied: MigrationResult['applied'] = [];
  let running: string | undefined;
  let storedSettings: string | undefined;
  const settings = async (trx: Kysely<unknown>) =>
    (await sql.raw<{ settings: string }>(STORED_SETTINGS).execute(trx)).rows[0]?.settings;
  const migrations = Object.fromEntries(
    files.map((file): [string, Migration] => [
      file.name,
      {
        up: async (trx) => {
          running = file.name;
          const started = performance.now();
          storedSettings ??= await settings(trx);
          await sql.raw(enclosed(file.sql)).execute(trx);
          // A file's SET must not reach the next one: applied alone or together, same result.
          await sql`RESET ALL`.execute(trx);
          const { rows } = await sql.raw<{ rolname: string }>(JOURNAL_GRANTEES).execute(trx);
          if (rows.length > 0) {
            throw new Error('application roles must have no privilege on the migration journal');
          }
          if ((await settings(trx)) !== storedSettings) {
            throw new Error(
              'a migration must not store settings on a role or a database (use SET LOCAL)',
            );
          }
          await sql`INSERT INTO migrations.file_hash (name, sha256)
                    VALUES (${file.name}, ${file.sha256})`.execute(trx);
          const durationMs = Math.round(performance.now() - started);
          applied.push({ name: file.name, durationMs });
          log(`ran ${file.name} (${String(durationMs)} ms)`);
          running = undefined;
        },
      },
    ]),
  );
  try {
    const migrator = new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
      migrationTableSchema: 'migrations',
    });
    const { error } = await migrator.migrateToLatest();
    if (error !== undefined) {
      const where = running === undefined ? 'the migration run' : `migration ${running}`;
      throw new MigrationError(
        'failed',
        `${where} failed, nothing was applied: ${describe(error)}`,
        { cause: error },
      );
    }
    if (applied.length > 0) log(`committed ${String(applied.length)} migration(s)`);
    return { applied };
  } finally {
    await db.destroy();
  }
}
