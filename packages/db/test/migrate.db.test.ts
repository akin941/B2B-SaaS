/** The runner against real databases, each test in one of its own. */
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localConnection, type LocalRole } from '../src/local-env.ts';
import { migrateToLatest, MigrationError } from '../src/migrate/index.ts';
import { createScratchDatabase, type ScratchDb } from '../src/test-support/index.ts';

const temporary = mkdtempSync(join(tmpdir(), 'migrate-'));
let database: ScratchDb;
let root: string;
let clients: pg.Client[] = [];
let count = 0;

beforeEach(async () => {
  database = await createScratchDatabase();
  root = join(temporary, String(count++));
  mkdirSync(root);
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.end()));
  clients = [];
  await database.drop();
});

afterAll(() => {
  rmSync(temporary, { recursive: true, force: true });
});

const FIRST = '20260101000000_first.sql';
const SECOND = '20260102000000_second.sql';
const THIRD = '20260103000000_third.sql';
const table = (name: string) => `CREATE TABLE app.${name} (id int PRIMARY KEY);`;

const write = (name: string, sql: string) => {
  writeFileSync(join(root, name), sql);
};

const migrate = (role: LocalRole = 'app_owner', options?: string) => {
  const lines: string[] = [];
  const connection = {
    ...localConnection({ role, database: database.name }),
    ...(options !== undefined && { options }),
  };
  return migrateToLatest({ connection, roots: [root], log: (line) => lines.push(line) }).then(
    (result) => ({ names: result.applied.map((m) => m.name), lines }),
  );
};

async function connect(role: LocalRole = 'app_owner'): Promise<pg.Client> {
  const client = await database.connect(role);
  clients.push(client);
  return client;
}

async function tables(): Promise<string[]> {
  const client = await connect();
  const { rows } = await client.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'app' ORDER BY 1`,
  );
  return rows.map((row) => row.name);
}

async function recorded(): Promise<string[]> {
  const client = await connect();
  const { rows } = await client.query<{ name: string }>(
    'SELECT name FROM migrations.file_hash ORDER BY 1',
  );
  return rows.map((row) => row.name);
}

const refusal = (kind: string, message: RegExp): unknown =>
  expect.objectContaining({
    name: 'MigrationError',
    kind,
    message: expect.stringMatching(message) as string,
  });

describe('migrateToLatest', () => {
  it('applies from zero, then has nothing to do', async () => {
    write(FIRST, table('one'));
    write(SECOND, `${table('two')}\n${table('three')}\n-- a last comment`);
    const first = await migrate();
    expect(first.names).toEqual([FIRST, SECOND]);
    expect(first.lines.join('\n')).toMatch(/ran 20260101000000_first\.sql \(\d+ ms\)/);
    expect(first.lines.join('\n')).not.toContain('CREATE TABLE');
    expect((await migrate()).names).toEqual([]);
    expect(await tables()).toEqual(['one', 'three', 'two']);
    expect(await recorded()).toEqual([FIRST, SECOND]);
  });

  it('applies none of the pending files when the third one fails', async () => {
    write(FIRST, table('one'));
    write(SECOND, table('two'));
    write(THIRD, 'SELECT 1 / 0;');
    const failure = await migrate().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MigrationError);
    expect(failure).toEqual(
      refusal('failed', /20260103000000_third\.sql failed, nothing was applied: division by zero/),
    );
    expect(await tables()).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it.each([
    ['COMMIT', 'COMMIT;'],
    ['commit behind a comment', '/* ; */ commit ;'],
    ['END', 'END;'],
    ['ROLLBACK', 'ROLLBACK;'],
    ['BEGIN', 'BEGIN;'],
    ['START TRANSACTION', 'START TRANSACTION;'],
    ['SAVEPOINT', 'SAVEPOINT here;'],
    ['COMMIT inside DO', 'DO $$ BEGIN COMMIT; END $$;'],
    ['an attempt to leave the enclosing block', '$$; END $$; COMMIT; DO $$ BEGIN'],
  ])('leaves nothing behind when a file uses %s', async (_name, statement) => {
    write(FIRST, table('one'));
    write(SECOND, `${table('two')}\n${statement}\n${table('three')}`);
    await expect(migrate()).rejects.toThrow(MigrationError);
    expect(await tables()).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it('says why a COMMIT is refused', async () => {
    write(FIRST, `${table('one')} COMMIT;`);
    await expect(migrate()).rejects.toThrow(/the runner owns the transaction/);
  });

  it('accepts a function body written with BEGIN ATOMIC', async () => {
    write(FIRST, 'CREATE FUNCTION app.one() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END;');
    expect((await migrate()).names).toEqual([FIRST]);
  });

  it('does not carry a SET from one file into the next', async () => {
    write(FIRST, `SET search_path = app; ${table('one')}`);
    // Unqualified: with the default search_path there is no schema app_owner may create it in.
    write(SECOND, 'CREATE TABLE two (id int);');
    await expect(migrate()).rejects.toThrow(/20260102000000_second\.sql failed/);
  });

  it('refuses an edited applied file and runs nothing', async () => {
    write(FIRST, table('one'));
    await migrate();
    write(FIRST, `${table('one')} -- touched`);
    write(SECOND, table('two'));
    await expect(migrate()).rejects.toEqual(
      refusal('edited', /^Applied migration was edited: 20260101000000_first\.sql$/),
    );
    expect(await tables()).toEqual(['one']);
  });

  it('refuses a missing applied file', async () => {
    write(FIRST, table('one'));
    write(SECOND, table('two'));
    await migrate();
    unlinkSync(join(root, FIRST));
    await expect(migrate()).rejects.toEqual(
      refusal('missing', /^Applied migration is missing: 20260101000000_first\.sql$/),
    );
  });

  it('refuses a pending file older than the newest applied one', async () => {
    write(SECOND, table('two'));
    await migrate();
    write(FIRST, table('one'));
    write(THIRD, table('three'));
    await expect(migrate()).rejects.toEqual(
      refusal('out-of-order', /20260101000000_first\.sql is older than the applied/),
    );
    expect(await tables()).toEqual(['two']);
  });

  it('refuses when the journal and the file hashes disagree', async () => {
    write(FIRST, table('one'));
    await migrate();
    await (await connect()).query('DELETE FROM migrations.file_hash');
    await expect(migrate()).rejects.toEqual(refusal('journal', /disagree/));
  });

  it.each<[string, LocalRole, string?]>([
    ['app_runtime', 'app_runtime'],
    ['app_auth', 'app_auth'],
    ['the superuser', 'superuser'],
    ['a superuser that only took the app_owner role', 'superuser', '-c role=app_owner'],
  ])('refuses to run as %s and creates nothing', async (_name, role, options) => {
    write(FIRST, table('one'));
    await expect(migrate(role, options)).rejects.toEqual(
      refusal('wrong-role', /^Migrations run only as app_owner, without superuser or BYPASSRLS/),
    );
    const owner = await connect();
    const { rows } = await owner.query(`SELECT to_regnamespace('migrations') AS journal`);
    expect(rows).toEqual([{ journal: null }]);
  });

  it('applies each migration once when two runners start together', async () => {
    write(FIRST, `SELECT pg_sleep(0.5); ${table('one')}`);
    write(SECOND, table('two'));
    const runs = await Promise.all([migrate(), migrate()]);
    expect(runs.map((r) => r.names.length).sort()).toEqual([0, 2]);
    expect(await recorded()).toEqual([FIRST, SECOND]);
  });

  it.each<LocalRole>(['app_runtime', 'app_auth'])('keeps the journal from %s', async (role) => {
    write(FIRST, table('one'));
    await migrate();
    const client = await connect(role);
    for (const relation of ['kysely_migration', 'kysely_migration_lock', 'file_hash']) {
      for (const statement of [
        `SELECT * FROM migrations.${relation}`,
        `DELETE FROM migrations.${relation}`,
        `INSERT INTO migrations.${relation} DEFAULT VALUES`,
        `TRUNCATE migrations.${relation}`,
      ]) {
        await expect(client.query(statement), statement).rejects.toMatchObject({ code: '42501' });
      }
    }
  });

  it.each([
    'GRANT USAGE ON SCHEMA migrations TO app_runtime;',
    'GRANT SELECT ON migrations.file_hash TO PUBLIC;',
    'GRANT UPDATE (sha256) ON migrations.file_hash TO app_auth;',
  ])('refuses a migration that runs "%s"', async (grant) => {
    write(FIRST, grant);
    await expect(migrate()).rejects.toThrow(/no privilege on the migration journal/);
    expect(await recorded()).toEqual([]);
  });

  it('refuses a migration that stores a setting on a role', async () => {
    write(FIRST, "ALTER ROLE app_owner SET statement_timeout = '7s';");
    await expect(migrate()).rejects.toThrow(/must not store settings on a role or a database/);
    const owner = await connect();
    const { rows } = await owner.query('SHOW statement_timeout');
    expect(rows).toEqual([{ statement_timeout: '0' }]);
  });

  it('creates functions that the application may run only when granted', async () => {
    write(FIRST, 'CREATE FUNCTION app.one() RETURNS int LANGUAGE sql RETURN 1;');
    await migrate();
    const runtime = await connect('app_runtime');
    await expect(runtime.query('SELECT app.one()')).rejects.toMatchObject({ code: '42501' });
  });

  it('creates no view in the schema of the application', async () => {
    await migrate();
    const owner = await connect();
    const { rows } = await owner.query(
      `SELECT relname FROM pg_class WHERE relkind IN ('v', 'm') AND relnamespace = 'app'::regnamespace`,
    );
    expect(rows).toEqual([]);
  });
});

describe('scratch database', () => {
  it('has the roles and defaults of the Compose database, also through the pooler', async () => {
    write(FIRST, table('one'));
    const migrated = await createScratchDatabase({ migrationRoots: [root] });
    try {
      const runtime = await migrated.connect('app_runtime', 'pooler');
      clients.push(runtime);
      const { rows } = await runtime.query(
        `SELECT current_database() AS db, count(*)::int AS n FROM app.one`,
      );
      expect(rows).toEqual([{ db: migrated.name, n: 0 }]);
      await expect(runtime.query('CREATE TEMPORARY TABLE t (id int)')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await migrated.drop();
    }
  });
});
