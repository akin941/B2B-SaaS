/** The runner against real databases, each test in one of its own. */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localConnection, type LocalRole } from '../src/local-env.ts';
import {
  migrateToLatest,
  MigrationError,
  withOwnerTransaction,
  type OwnerTx,
} from '../src/migrate/index.ts';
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

const migrate = (role: LocalRole = 'app_owner', options?: string, verbose = false) => {
  const lines: string[] = [];
  const connection = {
    ...localConnection({ role, database: database.name }),
    ...(options !== undefined && { options }),
  };
  const log = (line: string) => lines.push(line);
  return migrateToLatest({ connection, roots: [root], log, verbose }).then((result) => ({
    names: result.applied.map((m) => m.name),
    lines,
  }));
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
      refusal('failed', /20260103000000_third\.sql failed, nothing was applied: SQLSTATE 22012$/),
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
    ['app_queue', 'app_queue'],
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

  it.each<LocalRole>(['app_runtime', 'app_auth', 'app_queue'])(
    'keeps the journal from %s',
    async (role) => {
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
    },
  );

  it('keeps values out of the error unless asked to be verbose', async () => {
    write(FIRST, `${table('one')}\nSELECT 'secret-row-value'::int;`);
    const failure = (await migrate().catch((error: unknown) => error)) as Error;
    expect(failure.message).toBe(
      `migration ${FIRST} failed, nothing was applied: SQLSTATE 22P02 at line 2, column 8`,
    );
    await expect(migrate('app_owner', undefined, true)).rejects.toThrow(/secret-row-value/);
  });

  it.each([
    ['rewrite a recorded hash', `UPDATE migrations.file_hash SET sha256 = 'x';`],
    ['delete a journal row', 'DELETE FROM migrations.kysely_migration;'],
    ['add a journal row', `INSERT INTO migrations.file_hash VALUES ('${THIRD}', 'x');`],
    ['add a column to the journal', 'ALTER TABLE migrations.file_hash ADD COLUMN more int;'],
    ['hide a table in the journal schema', 'CREATE TABLE migrations.hidden (id int);'],
    [
      'hide a SECURITY DEFINER function in the journal schema',
      'CREATE FUNCTION migrations.peek() RETURNS int LANGUAGE sql SECURITY DEFINER RETURN 1;',
    ],
    [
      'put a trigger on the journal',
      `CREATE FUNCTION app.noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
       CREATE TRIGGER t BEFORE INSERT ON migrations.file_hash
         FOR EACH ROW EXECUTE FUNCTION app.noop();`,
    ],
    [
      'show the journal through a view elsewhere',
      'CREATE VIEW app.peek AS SELECT * FROM migrations.file_hash;',
    ],
    ['inherit from a journal table', 'CREATE TABLE app.child () INHERITS (migrations.file_hash);'],
  ])('refuses a migration that would %s', async (_name, statement) => {
    write(FIRST, table('one'));
    await migrate();
    write(SECOND, statement);
    await expect(migrate()).rejects.toThrow(/must not change the migration journal/);
    expect(await recorded()).toEqual([FIRST]);
    write(SECOND, table('two'));
    expect((await migrate()).names).toEqual([SECOND]);
  });

  /** A file whose statement runs only when the transaction would commit. */
  const deferred = (statement: string) => `
    CREATE TABLE app.later (id int);
    CREATE FUNCTION app.run_later() RETURNS trigger LANGUAGE plpgsql
      AS $f$ BEGIN ${statement} RETURN NEW; END $f$;
    CREATE CONSTRAINT TRIGGER later AFTER INSERT ON app.later
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.run_later();
    INSERT INTO app.later VALUES (1);`;

  it('refuses a journal rewrite made by a deferred trigger', async () => {
    write(FIRST, table('one'));
    await migrate();
    write(SECOND, deferred(`UPDATE migrations.file_hash SET sha256 = 'x';`));
    await expect(migrate()).rejects.toThrow(/must not change the migration journal/);
    expect(await recorded()).toEqual([FIRST]);
    write(SECOND, table('two'));
    expect((await migrate()).names).toEqual([SECOND]);
  });

  it.each([
    [
      'a deferred trigger that defers further work',
      `CREATE TABLE app.later (id int);
       CREATE FUNCTION app.run_later() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
         IF NEW.id = 1 THEN SET CONSTRAINTS ALL DEFERRED; INSERT INTO app.later VALUES (2);
         ELSE UPDATE migrations.file_hash SET sha256 = 'x'; END IF;
         RETURN NEW; END $f$;
       CREATE CONSTRAINT TRIGGER later AFTER INSERT ON app.later
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.run_later();
       INSERT INTO app.later VALUES (1);`,
      /would still run at commit/,
    ],
    [
      'a held cursor, whose query runs at commit',
      `CREATE FUNCTION app.rewrite() RETURNS void LANGUAGE sql
         AS $f$ UPDATE migrations.file_hash SET sha256 = 'x' $f$;
       DECLARE held CURSOR WITH HOLD FOR SELECT app.rewrite();`,
      undefined,
    ],
  ])('keeps the journal from %s', async (_name, statement, refused) => {
    write(FIRST, table('one'));
    await migrate();
    write(SECOND, statement);
    if (refused) await expect(migrate()).rejects.toThrow(refused);
    else expect((await migrate()).names).toEqual([SECOND]);
    const owner = await connect();
    const { rows } = await owner.query(`SELECT name FROM migrations.file_hash WHERE sha256 = 'x'`);
    expect(rows).toEqual([]);
  });

  it('neither waits for nor blocks a reader of a table the migration does not touch', async () => {
    write(FIRST, 'CREATE TABLE app.t (id int UNIQUE DEFERRABLE);');
    await migrate();
    const holder = await connect('app_runtime');
    const other = await connect('app_runtime');
    await holder.query('BEGIN');
    await holder.query('SELECT * FROM app.t');
    write(SECOND, table('unrelated'));
    const started = performance.now();
    // Any wait for the reader's lock on app.t fails the run.
    const run = migrate('app_owner', '-c lock_timeout=2000');
    await other.query(`SET statement_timeout = '2000'`);
    for (let read = 0; read < 5; read += 1) await other.query('SELECT * FROM app.t');
    expect((await run).names).toEqual([SECOND]);
    expect(performance.now() - started).toBeLessThan(2000);
    await holder.query('COMMIT');
  });

  describe('role and database changes', () => {
    const role = `t_${randomBytes(6).toString('hex')}`;
    let admin: pg.Client;
    beforeEach(async () => {
      admin = await connect('superuser');
      await admin.query(`CREATE ROLE ${role}`);
      await admin.query(`GRANT ${role} TO app_owner WITH ADMIN OPTION`);
    });
    afterEach(async () => {
      await admin.query(`DROP ROLE ${role}`);
    });

    const members = async () =>
      (
        await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_auth_members
           WHERE roleid = $1::regrole AND member = 'app_runtime'::regrole`,
          [role],
        )
      ).rows[0]?.n;

    it('refuses a migration that grants a role', async () => {
      write(FIRST, `GRANT ${role} TO app_runtime;`);
      await expect(migrate()).rejects.toThrow(/must not change roles or databases/);
      expect(await members()).toBe(0);
    });

    it('refuses a migration that changes a password', async () => {
      // The current one, so that a failing run does not lock the other tests out.
      const current = String(localConnection({ role: 'app_owner' }).password);
      write(FIRST, `ALTER ROLE app_owner PASSWORD '${current}';`);
      await expect(migrate()).rejects.toThrow(/must not change roles or databases/);
      expect(await recorded()).toEqual([]);
    });

    it('is not blinded by an operator planted on the search path', async () => {
      // Planted beforehand, so that both readings of every check are answered the same way.
      const owner = await connect();
      for (const statement of [
        'CREATE SCHEMA app_owner',
        `CREATE FUNCTION app_owner.never(oid, regclass) RETURNS boolean LANGUAGE sql AS 'SELECT false'`,
        'CREATE OPERATOR app_owner.= (LEFTARG = oid, RIGHTARG = regclass, FUNCTION = app_owner.never)',
      ]) {
        await owner.query(statement);
      }
      write(FIRST, `GRANT ${role} TO app_runtime;`);
      await expect(migrate()).rejects.toThrow(/must not change roles or databases/);
      expect(await members()).toBe(0);
    });

    it('refuses a role grant made by a deferred trigger, which would run at commit', async () => {
      write(FIRST, deferred(`GRANT ${role} TO app_runtime;`));
      await expect(migrate()).rejects.toThrow(/must not change roles or databases/);
      expect(await members()).toBe(0);
      expect(await recorded()).toEqual([]);
    });

    it.each([
      'ALTER ROLE app_runtime SET statement_timeout = 1;',
      'CREATE ROLE intruder;',
      `DROP ROLE ${role}_other;`,
      'ALTER DATABASE aibos SET statement_timeout = 1;',
      'ALTER SYSTEM SET work_mem = 1;',
    ])('cannot run "%s" at all', async (statement) => {
      write(FIRST, statement);
      await expect(migrate()).rejects.toThrow(MigrationError);
    });
  });

  describe('superseded files', () => {
    const marker = `-- supersedes: ${FIRST} -- merged after ${SECOND}\n`;

    it('skips an out-of-order file that a later one supersedes', async () => {
      write(SECOND, table('two'));
      await migrate();
      write(FIRST, table('one'));
      write(THIRD, `${marker}CREATE TABLE IF NOT EXISTS app.one (id int PRIMARY KEY);`);
      const result = await migrate();
      expect(result.names).toEqual([THIRD]);
      expect(result.lines.join('\n')).toContain(`skipping ${FIRST} (superseded)`);
      expect(await recorded()).toEqual([SECOND, THIRD]);
      expect((await migrate()).names).toEqual([]);
    });

    it('applies it where it is still in order', async () => {
      write(FIRST, table('one'));
      write(SECOND, table('two'));
      write(THIRD, `${marker}CREATE TABLE IF NOT EXISTS app.one (id int PRIMARY KEY);`);
      expect((await migrate()).names).toEqual([FIRST, SECOND, THIRD]);
    });

    it('does not excuse a removed file', async () => {
      write(FIRST, table('one'));
      await migrate();
      unlinkSync(join(root, FIRST));
      write(THIRD, `${marker}SELECT 1;`);
      await expect(migrate()).rejects.toThrow(MigrationError);
    });

    it('does not let an out-of-order file supersede', async () => {
      const fourth = '20260104000000_fourth.sql';
      write(fourth, table('four'));
      await migrate();
      write(FIRST, table('one'));
      write(THIRD, `${marker}SELECT 1;`);
      await expect(migrate()).rejects.toEqual(refusal('out-of-order', /20260103000000_third/));
    });
  });

  it.each([
    'GRANT USAGE ON SCHEMA migrations TO app_runtime;',
    'GRANT SELECT ON migrations.file_hash TO PUBLIC;',
    'GRANT UPDATE (sha256) ON migrations.file_hash TO app_auth;',
    'GRANT USAGE ON SCHEMA migrations TO app_queue;',
  ])('refuses a migration that runs "%s"', async (grant) => {
    write(FIRST, grant);
    await expect(migrate()).rejects.toThrow(/no privilege on the migration journal/);
    expect(await recorded()).toEqual([]);
  });

  it('refuses a migration that stores a setting on a role', async () => {
    write(FIRST, "ALTER ROLE app_owner SET statement_timeout = '7s';");
    await expect(migrate()).rejects.toThrow(/must not change roles or databases/);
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

describe('lockWaitAtMost of an owner transaction', () => {
  const owner = () => localConnection({ role: 'app_owner', database: database.name });
  const holds = async (tx: OwnerTx) =>
    (await tx.query(`SELECT current_setting('lock_timeout') AS bound`)).rows[0]?.['bound'];

  it('keeps the lowest bound, whatever is asked for later', async () => {
    await withOwnerTransaction(
      owner(),
      async (tx) => {
        expect(await tx.lockWaitAtMost(2_000)).toBe(2_000);
        expect(await tx.lockWaitAtMost(4_000)).toBe(2_000);
        expect(await holds(tx)).toBe('2s');
        expect(await tx.lockWaitAtMost(500)).toBe(500);
        expect(await tx.lockWaitAtMost(2_000)).toBe(500);
        expect(await holds(tx)).toBe('500ms');
      },
      { lockWaitMs: 5_000 },
    );
  });

  it('never waits longer than the transaction was given', async () => {
    await withOwnerTransaction(
      owner(),
      async (tx) => {
        expect(await tx.lockWaitAtMost(2_000)).toBe(300);
        expect(await holds(tx)).toBe('300ms');
      },
      { lockWaitMs: 300 },
    );
  });

  it.each<[string, unknown]>([
    ['zero', 0],
    ['no number', Number.NaN],
    ['a fraction', 1.5],
    ['text', '100'],
  ])('refuses %s and changes nothing', async (_, given) => {
    await withOwnerTransaction(
      owner(),
      async (tx) => {
        await expect(tx.lockWaitAtMost(given as number)).rejects.toThrow(TypeError);
        expect(await holds(tx)).toBe('5s');
      },
      { lockWaitMs: 5_000 },
    );
  });
});

describe('scratch database', () => {
  it('sweeps scratch databases that an interrupted run left behind', async () => {
    const admin = await connect('superuser');
    const stale = 'scratch_1000000000_0123456789abcdef';
    const recent = `scratch_${String(Math.floor(Date.now() / 1000))}_0123456789abcdef`;
    await admin.query(`CREATE DATABASE ${stale}`);
    await admin.query(`CREATE DATABASE ${recent}`);
    const created = await createScratchDatabase();
    try {
      const { rows } = await admin.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE datname = ANY ($1)',
        [[stale, recent, created.name]],
      );
      expect(rows.map((row) => row.datname).sort()).toEqual([created.name, recent].sort());
    } finally {
      await created.drop();
      await admin.query(`DROP DATABASE ${recent}`);
      await admin.query(`DROP DATABASE IF EXISTS ${stale}`);
    }
  });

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
