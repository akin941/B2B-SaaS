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
import { TenantId } from '@aibos/contracts';
import pg from 'pg';
import { discoverMigrations, type MigrationFile } from './discover.ts';
import { MigrationError } from './error.ts';

export interface MigrateOptions {
  connection: pg.ClientConfig;
  roots: string[];
  log: (line: string) => void;
  /** Put the server's error text, which can quote values, into the failure message. */
  verbose?: boolean;
}

export interface MigrationResult {
  applied: { name: string; durationMs: number }[];
}

/**
 * For the runner's own queries: a migration can create a schema on the default search path with an
 * operator that answers a check's comparison its own way.
 */
const OWN_PATH = 'SET search_path = pg_catalog, pg_temp';

/** Held for the whole run, so that a second runner reads the journal only after the first. */
const LOCK_KEY = '4207849130077';

const JOURNAL = `
CREATE SCHEMA IF NOT EXISTS migrations;
CREATE TABLE IF NOT EXISTS migrations.file_hash (name text PRIMARY KEY, sha256 text NOT NULL);
`;

/**
 * Catalogs of roles and databases that this transaction has written to: passwords, attributes,
 * memberships and stored settings. They are cluster-wide. A password cannot be read back, but
 * changing anything takes a write lock that is held until the transaction ends.
 */
const CLUSTER_WRITES = `
SELECT DISTINCT relation::pg_catalog.regclass::pg_catalog.text AS catalog
FROM pg_catalog.pg_locks
WHERE pid = pg_catalog.pg_backend_pid() AND locktype = 'relation'
  AND mode NOT IN ('AccessShareLock', 'RowShareLock')
  AND relation = ANY (ARRAY['pg_catalog.pg_authid', 'pg_catalog.pg_auth_members',
        'pg_catalog.pg_database', 'pg_catalog.pg_db_role_setting',
        'pg_catalog.pg_parameter_acl']::pg_catalog.regclass[])`;

/**
 * Everything about the journal: its rows, its shape, every object in its schema and whatever
 * depends on its tables from outside (a view, a foreign key, a child table).
 */
const JOURNAL_STATE = `
WITH journal AS (
  SELECT oid, nspowner, nspacl FROM pg_catalog.pg_namespace WHERE nspname = 'migrations'
),
tables AS (
  SELECT c.* FROM pg_catalog.pg_class c JOIN journal j ON c.relnamespace = j.oid
)
SELECT pg_catalog.concat_ws(E'\\n',
  (SELECT ROW(nspowner, nspacl)::text FROM journal),
  ARRAY(SELECT ROW(d.classid, d.objid)::text FROM pg_catalog.pg_depend d JOIN journal j
          ON d.refclassid = 'pg_catalog.pg_namespace'::pg_catalog.regclass AND d.refobjid = j.oid
        ORDER BY 1)::text,
  ARRAY(SELECT ROW(d.classid, d.objid, d.refobjid, d.refobjsubid)::text
        FROM pg_catalog.pg_depend d JOIN tables t
          ON d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.refobjid = t.oid
        ORDER BY 1)::text,
  ARRAY(SELECT ROW(oid, relname, relkind, relowner, relacl, reloptions, relrowsecurity,
                   relforcerowsecurity, relpersistence)::text FROM tables ORDER BY 1)::text,
  ARRAY(SELECT ROW(a.attrelid, a.attnum, a.attname, a.atttypid, a.attnotnull, a.attacl,
                   pg_catalog.pg_get_expr(d.adbin, d.adrelid))::text
        FROM pg_catalog.pg_attribute a JOIN tables t ON a.attrelid = t.oid
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        ORDER BY 1)::text,
  ARRAY(SELECT ROW(g.tgrelid, g.tgname, g.tgenabled)::text FROM pg_catalog.pg_trigger g
        JOIN tables t ON g.tgrelid = t.oid ORDER BY 1)::text,
  ARRAY(SELECT ROW(w.ev_class, w.rulename, w.ev_enabled)::text FROM pg_catalog.pg_rewrite w
        JOIN tables t ON w.ev_class = t.oid ORDER BY 1)::text,
  ARRAY(SELECT ROW(p.polrelid, p.polname)::text FROM pg_catalog.pg_policy p
        JOIN tables t ON p.polrelid = t.oid ORDER BY 1)::text,
  ARRAY(SELECT ROW(i.inhrelid, i.inhparent)::text FROM pg_catalog.pg_inherits i
        JOIN tables t ON i.inhparent = t.oid ORDER BY 1)::text,
  ARRAY(SELECT ROW(name, sha256)::text FROM migrations.file_hash ORDER BY 1)::text,
  ARRAY(SELECT ROW(name, "timestamp")::text FROM migrations.kysely_migration ORDER BY 1)::text,
  ARRAY(SELECT ROW(id, is_locked)::text FROM migrations.kysely_migration_lock ORDER BY 1)::text
) AS state`;

/** Application roles that hold any privilege on the journal. */
const JOURNAL_GRANTEES = `
SELECT r.rolname FROM pg_catalog.pg_roles r
WHERE r.rolname IN ('app_runtime', 'app_auth', 'app_queue') AND (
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

/**
 * Throws unless every applied file is still here, unchanged, and every new one comes after.
 * Returns the names of the pending files to leave out: older than an applied one, and superseded
 * by a later file. A file that was never applied anywhere in order keeps its place.
 */
async function verifyJournal(client: pg.Client, files: MigrationFile[]): Promise<Set<string>> {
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
  const early = files.filter((file) => !recorded.has(file.name) && file.name < (latest ?? ''));
  const skipped = new Set<string>();
  // Latest first: a marker counts only if its own file is not itself left out.
  for (const file of [...files].reverse()) {
    if (file.supersedes !== undefined && !skipped.has(file.name)) {
      if (early.some((e) => e.name === file.supersedes)) skipped.add(file.supersedes);
    }
  }
  const refused = early.find((file) => !skipped.has(file.name));
  if (refused) {
    throw new MigrationError(
      'out-of-order',
      `Pending migration ${refused.name} is older than the applied ${String(latest)} ` +
        '(see "Sırası bozulan migration" in docs/process/CI_GATES.md)',
    );
  }
  return skipped;
}

/**
 * Nothing of a file may be left to run at commit, after the checks. A trigger can defer further
 * work while the deferred triggers run; PostgreSQL refuses to alter a table with such work
 * pending, which is how it shows. The ALTER itself is rolled back.
 */
async function assertNothingDeferred(trx: Kysely<unknown>): Promise<void> {
  const { rows } = await sql<{ name: string }>`
    SELECT DISTINCT pg_catalog.format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid = g.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE g.tgdeferrable AND EXISTS (
      -- Pending work needs a write, so only tables this transaction wrote: the ALTER below takes
      -- the strongest lock, which must not reach a table the migrations never touched.
      SELECT FROM pg_catalog.pg_locks l
      WHERE l.pid = pg_catalog.pg_backend_pid() AND l.locktype = 'relation' AND l.relation = c.oid
        AND l.mode NOT IN ('AccessShareLock', 'RowShareLock'))`.execute(trx);
  for (const { name } of rows) {
    await sql`SAVEPOINT pending`.execute(trx);
    try {
      await sql.raw(`ALTER TABLE ${name} OWNER TO CURRENT_USER`).execute(trx);
    } catch (error) {
      if ((error as { code?: string }).code !== '55006') throw error;
      throw new Error(`a deferred trigger on ${name} would still run at commit`, { cause: error });
    } finally {
      await sql`ROLLBACK TO SAVEPOINT pending`.execute(trx);
    }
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

interface ServerError {
  message?: string;
  code?: string;
  internalPosition?: string;
  internalQuery?: string;
}

/** The line and column in the file, when the server names a position in its text. */
function position({ internalPosition, internalQuery }: ServerError, script: string): string {
  if (internalPosition === undefined || !internalQuery?.startsWith(script)) return '';
  const before = internalQuery.slice(0, Number(internalPosition) - 1).split('\n');
  return ` at line ${String(before.length)}, column ${String((before.at(-1)?.length ?? 0) + 1)}`;
}

function describe(error: unknown, script: string | undefined, verbose: boolean): string {
  const failure = error as ServerError;
  const { message = String(error), code } = failure;
  // Without a SQLSTATE it is our own refusal or a lost connection, which quote nothing.
  if (code === undefined || !/^[0-9A-Z]{5}$/.test(code)) return message;
  const transaction = code === '2D000' || /transaction commands/.test(message);
  const hint = transaction
    ? ' (BEGIN, COMMIT and ROLLBACK are not allowed in a migration: the runner owns the transaction)'
    : '';
  const where = script === undefined ? '' : position(failure, script);
  return `SQLSTATE ${code}${where}${verbose ? `: ${message}` : ''}${hint}`;
}

export async function migrateToLatest({
  connection,
  roots,
  log,
  verbose = false,
}: MigrateOptions): Promise<MigrationResult> {
  const files = await discoverMigrations(roots);
  const lock = new pg.Client(connection);
  // A dropped connection surfaces on the next query; without a listener it would end the process.
  lock.on('error', () => undefined);
  await lock.connect();
  try {
    await lock.query(OWN_PATH);
    await assertOwnerRole(lock);
    await lock.query('SELECT pg_catalog.pg_advisory_lock($1)', [LOCK_KEY]);
    await lock.query(JOURNAL);
    const skipped = await verifyJournal(lock, files);
    for (const name of skipped) log(`skipping ${name} (superseded)`);
    const pending = files.filter((file) => !skipped.has(file.name));
    return await apply(connection, pending, log, verbose);
  } finally {
    // Ending the session releases the lock.
    await lock.end();
  }
}

async function apply(
  connection: pg.ClientConfig,
  files: MigrationFile[],
  log: (line: string) => void,
  verbose: boolean,
): Promise<MigrationResult> {
  const pool = new pg.Pool({ ...connection, max: 1 });
  pool.on('error', () => undefined);
  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
  const applied: MigrationResult['applied'] = [];
  let running: MigrationFile | undefined;
  const state = async (trx: Kysely<unknown>) =>
    (await sql.raw<{ state: string }>(JOURNAL_STATE).execute(trx)).rows[0]?.state;
  const migrations = Object.fromEntries(
    files.map((file): [string, Migration] => [
      file.name,
      {
        up: async (trx) => {
          running = file;
          const started = performance.now();
          await sql.raw(OWN_PATH).execute(trx);
          const journal = await state(trx);
          await sql`RESET search_path`.execute(trx);
          await sql.raw(enclosed(file.sql)).execute(trx);
          // Deferred constraint triggers run now, so that the checks below see what they do
          // instead of commit running them after the last check.
          await sql`SET CONSTRAINTS ALL IMMEDIATE`.execute(trx);
          // A file's SET must not reach the next one: applied alone or together, same result.
          await sql`RESET ALL`.execute(trx);
          await sql.raw(OWN_PATH).execute(trx);
          await assertNothingDeferred(trx);
          // A held cursor's query would run at commit too; closing it means it never runs.
          await sql`CLOSE ALL`.execute(trx);
          const { rows } = await sql.raw<{ rolname: string }>(JOURNAL_GRANTEES).execute(trx);
          if (rows.length > 0) {
            throw new Error('application roles must have no privilege on the migration journal');
          }
          if ((await state(trx)) !== journal) {
            throw new Error('a migration must not change the migration journal or its schema');
          }
          const written = (await sql.raw<{ catalog: string }>(CLUSTER_WRITES).execute(trx)).rows;
          if (written.length > 0) {
            throw new Error(
              'a migration must not change roles or databases (passwords, attributes, ' +
                `memberships, stored settings): wrote ${written.map((r) => r.catalog).join(', ')}`,
            );
          }
          await sql`RESET search_path`.execute(trx);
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
      const where = running === undefined ? 'the migration run' : `migration ${running.name}`;
      throw new MigrationError(
        'failed',
        `${where} failed, nothing was applied: ${describe(error, running?.sql, verbose)}`,
        { cause: error },
      );
    }
    if (applied.length > 0) log(`committed ${String(applied.length)} migration(s)`);
    return { applied };
  } finally {
    await db.destroy();
  }
}

/** A connection of the schema's owner inside one transaction. */
export interface OwnerTx {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  /**
   * From here to the end of the transaction, no lock is waited for longer than this, nor longer than
   * the transaction was given or an earlier call asked: the lowest bound holds. For a statement behind
   * which others queue while it waits. Returns the bound that holds now, in milliseconds.
   */
  lockWaitAtMost(ms: number): Promise<number>;
}

/** For how long `withOwnerTransaction` waits for a lock unless told otherwise. */
const OWNER_LOCK_WAIT_MS = 60_000;

/**
 * One transaction as `app_owner`, for what a deploy writes beside the migrations (the catalogue).
 * It holds the lock of the migration runner, so that no migration and no other such run goes on
 * beside it: a second one waits and then reads what the first has committed. Rejects with the
 * error of `work`, after a rollback. As the runner, straight to PostgreSQL.
 *
 * @throws MigrationError `locked` where that lock, or one on a table, is not free within
 * `lockWaitMs`: a deploy step says why it stops instead of standing still
 */
export async function withOwnerTransaction<T>(
  connection: pg.ClientConfig,
  work: (tx: OwnerTx) => Promise<T>,
  { lockWaitMs = OWNER_LOCK_WAIT_MS }: { readonly lockWaitMs?: number } = {},
): Promise<T> {
  // It becomes part of a statement, and 0 would switch the bound off.
  if (!Number.isInteger(lockWaitMs) || lockWaitMs < 1) throw new TypeError('lockWaitMs');
  const client = new pg.Client(connection);
  client.on('error', () => undefined);
  await client.connect();
  try {
    await client.query(OWN_PATH);
    await assertOwnerRole(client);
    await client.query(`SET lock_timeout = ${String(lockWaitMs)}`);
    await client.query('SELECT pg_catalog.pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query('BEGIN');
    let bound = lockWaitMs;
    const result = await work({
      query: (text, values) => client.query(text, values),
      lockWaitAtMost: async (ms) => {
        // As above: it becomes part of a statement, and 0 would switch the bound off.
        if (!Number.isInteger(ms) || ms < 1) throw new TypeError('lockWaitAtMost');
        bound = Math.min(ms, bound);
        await client.query(`SET LOCAL lock_timeout = ${String(bound)}`);
        return bound;
      },
    });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== '55P03') throw error;
    throw new MigrationError(
      'locked',
      'Nothing was written: another migration or synchronisation holds a lock: gave up after ' +
        `${String(lockWaitMs)} ms. Run it again when that one is done`,
      { cause: error },
    );
  } finally {
    // Ending the session rolls back what was not committed and releases the lock.
    await client.end();
  }
}

/** Who the operator is to the database: the policies of a licence and of its event name it. */
const OPERATOR_ACTOR = 'system:operator';

export interface OperatorTx extends OwnerTx {
  /** The one tenant of the transaction. */
  readonly tenantId: string;
}

/**
 * `withOwnerTransaction` for one command of the deployment's operator on one tenant: the
 * transaction is opened for that tenant and in the operator's name, so that row-level security,
 * which holds the owner too, lets it reach that tenant's rows where a policy says so.
 *
 * @throws as `withOwnerTransaction`; a validation error for an id that is no UUID
 */
export async function withOperatorTransaction<T>(
  connection: pg.ClientConfig,
  tenantId: string,
  work: (tx: OperatorTx) => Promise<T>,
  options: { readonly lockWaitMs?: number } = {},
): Promise<T> {
  const id = TenantId.parse(tenantId);
  return withOwnerTransaction(
    connection,
    async (tx) => {
      await tx.query(
        `SELECT pg_catalog.set_config('app.tenant_id', $1, true),
                pg_catalog.set_config('app.actor_id', $2, true)`,
        [id, OPERATOR_ACTOR],
      );
      return work({ ...tx, tenantId: id });
    },
    options,
  );
}
