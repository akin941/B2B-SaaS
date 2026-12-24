import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertRuntimeRole } from '../src/bootstrap/index.ts';
import { connect, connectAs, password, prefix } from './database.ts';

const run = prefix();
const table = `app.${run}_item`;
const DENIED = { code: '42501' };
let owner: pg.Client;
let runtime: pg.Client;
let auth: pg.Client;
let queue: pg.Client;

beforeAll(async () => {
  owner = await connect('app_owner');
  runtime = await connect('app_runtime');
  auth = await connect('app_auth');
  queue = await connect('app_queue');
  await owner.query(`CREATE TABLE ${table} (id serial PRIMARY KEY, label text NOT NULL)`);
  await owner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  await owner.query(`CREATE POLICY all_rows ON ${table} USING (true) WITH CHECK (true)`);
});

afterAll(async () => {
  await owner.query(`DROP TABLE IF EXISTS ${table}`);
  await Promise.all([owner.end(), runtime.end(), auth.end(), queue.end()]);
});

describe('roles', () => {
  it('have the intended attributes and no memberships', async () => {
    const { rows } = await runtime.query(
      `SELECT r.rolname, r.rolcanlogin, r.rolinherit,
              r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
                OR r.rolbypassrls AS elevated,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships
       FROM pg_roles r WHERE r.rolname LIKE 'app\\_%' ORDER BY 1`,
    );
    const plain = { rolcanlogin: true, elevated: false, memberships: 0 };
    expect(rows).toEqual([
      { rolname: 'app_auth', rolinherit: false, ...plain },
      { rolname: 'app_owner', rolinherit: true, ...plain },
      { rolname: 'app_queue', rolinherit: false, ...plain },
      { rolname: 'app_runtime', rolinherit: false, ...plain },
    ]);
  });

  it('cannot log in from the host with a wrong password', async () => {
    for (const user of ['postgres', 'app_owner', 'app_runtime', 'app_auth', 'app_queue']) {
      await expect(connectAs({ user, password: 'wrong' })).rejects.toMatchObject({
        code: '28P01',
      });
    }
  });

  it('other than those of the two gates cannot use the pooler', async () => {
    for (const role of ['postgres', 'app_owner', 'app_queue'] as const) {
      await expect(
        connectAs({ user: role, password: password(role), pooled: true }),
      ).rejects.toThrow(/authentication failed|no such user/i);
    }
  });
});

describe('app_runtime', () => {
  it.each([
    ['create a table in app', `CREATE TABLE app.${run}_mine (id int)`],
    ['create a table in public', `CREATE TABLE public.${run}_mine (id int)`],
    ['create a temporary table', `CREATE TEMPORARY TABLE ${run}_mine (id int)`],
    ['create a schema', `CREATE SCHEMA ${run}_mine`],
    ['disable row-level security', `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`],
    ['switch to app_owner', 'SET ROLE app_owner'],
    ['read pg_authid', 'SELECT * FROM pg_authid'],
    ['truncate', `TRUNCATE ${table}`],
  ])('cannot %s', async (_what, sql) => {
    await expect(runtime.query(sql)).rejects.toMatchObject(DENIED);
  });

  it('can select, insert, update and delete in a table app_owner creates', async () => {
    const inserted = await runtime.query(`INSERT INTO ${table} (label) VALUES ('a') RETURNING id`);
    expect(inserted.rowCount).toBe(1);
    expect((await runtime.query(`UPDATE ${table} SET label = 'b'`)).rowCount).toBe(1);
    expect((await runtime.query(`SELECT label FROM ${table}`)).rows).toEqual([{ label: 'b' }]);
    expect((await runtime.query(`DELETE FROM ${table}`)).rowCount).toBe(1);
  });

  it('gets no other table or sequence privilege', async () => {
    const { rows } = await runtime.query(
      `SELECT has_table_privilege($1, 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN') AS table_extra,
              has_sequence_privilege($2, 'SELECT, UPDATE') AS sequence_extra`,
      [table, `${table}_id_seq`],
    );
    expect(rows).toEqual([{ table_extra: false, sequence_extra: false }]);
  });
});

const ROLES = ['app_runtime', 'app_auth', 'app_queue'] as const;
describe.each(ROLES)('%s has no foothold outside RLS', (role) => {
  const client = (): pg.Client =>
    ({ app_runtime: runtime, app_auth: auth, app_queue: queue })[role];

  it.each(['postgres', 'template1'])('cannot connect to %s', async (database) => {
    await expect(
      connectAs({ user: role, password: password(role), database }),
    ).rejects.toMatchObject(DENIED);
  });

  // The pooler forwards any database name; PostgreSQL still refuses these two.
  it.each(['postgres', 'template1'])('cannot reach %s through the pooler', async (database) => {
    const attempt = async () => {
      const pooled = await connectAs({
        user: role,
        password: password(role),
        database,
        pooled: true,
      });
      try {
        await pooled.query('SELECT 1');
      } finally {
        await pooled.end();
      }
    };
    // The pooler does not know app_queue at all.
    const refusal = role === 'app_queue' ? /authentication failed/i : /permission denied/i;
    await expect(attempt()).rejects.toThrow(refusal);
  });

  it.each([
    'lo_creat(-1)',
    'lo_create(0)',
    `lo_from_bytea(0, 'x')`,
    `lo_put(1, 0, 'x')`,
    `lowrite(0, 'x')`,
    'lo_truncate(0, 0)',
    'lo_truncate64(0, 0)',
  ])('cannot call %s', async (call) => {
    // Rolled back, so that a failing run leaves no large object behind.
    await client().query('BEGIN');
    try {
      await expect(client().query(`SELECT ${call}`)).rejects.toMatchObject(DENIED);
    } finally {
      await client().query('ROLLBACK');
    }
  });
});

describe('functions app_owner creates', () => {
  const definer = `app.${run}_definer`;

  beforeAll(async () => {
    await owner.query(
      `CREATE FUNCTION ${definer}() RETURNS text LANGUAGE sql SECURITY DEFINER
       SET search_path = '' RETURN current_user`,
    );
  });

  afterAll(async () => {
    await owner.query(`DROP FUNCTION IF EXISTS ${definer}()`);
  });

  it('are not executable until granted', async () => {
    for (const role of ROLES) {
      const { rows } = await owner.query(
        `SELECT has_function_privilege($1, $2, 'EXECUTE') AS execute`,
        [role, `${definer}()`],
      );
      expect(rows).toEqual([{ execute: false }]);
    }
    await expect(runtime.query(`SELECT ${definer}()`)).rejects.toMatchObject(DENIED);
    await owner.query(`GRANT EXECUTE ON FUNCTION ${definer}() TO app_runtime`);
    expect((await runtime.query(`SELECT ${definer}() AS who`)).rows).toEqual([
      { who: 'app_owner' },
    ]);
  });
});

describe('app_runtime changing itself', () => {
  // ALTER ROLE is transactional: each case is rolled back.
  beforeEach(async () => {
    await runtime.query('BEGIN');
  });

  afterEach(async () => {
    await runtime.query('ROLLBACK');
  });

  it.each([
    ['search_path', 'public'],
    ['statement_timeout', '0'],
  ])('can persist %s, which the role assertion then rejects', async (setting, value) => {
    await runtime.query(`ALTER ROLE current_user SET ${setting} = '${value}'`);
    await expect(assertRuntimeRole(runtime)).rejects.toThrow(`role-setting [${setting}]`);
  });

  it('cannot persist an app.* setting', async () => {
    await expect(
      runtime.query(`ALTER ROLE current_user SET app.tenant_id = 'planted'`),
    ).rejects.toMatchObject(DENIED);
  });

  it('can change its own password', async () => {
    await expect(
      runtime.query(`ALTER ROLE current_user PASSWORD 'rolled-back'`),
    ).resolves.toMatchObject({ command: 'ALTER' });
  });
});

describe('app_auth', () => {
  it.each([
    ['read', `SELECT * FROM ${table}`],
    ['insert into', `INSERT INTO ${table} (label) VALUES ('a')`],
    ['update', `UPDATE ${table} SET label = 'b'`],
    ['delete from', `DELETE FROM ${table}`],
    ['create in app, which would let it write', `CREATE TABLE app.${run}_auth (id int)`],
  ])('cannot %s a table of app_owner', async (_what, sql) => {
    await expect(auth.query(sql)).rejects.toMatchObject(DENIED);
  });

  it('may use the schema and nothing in a table that names no grant for it', async () => {
    const { rows } = await auth.query(
      `SELECT has_schema_privilege('app', 'USAGE') AS usage,
              has_schema_privilege('app', 'CREATE') AS create,
              has_any_column_privilege($1, 'SELECT, INSERT, UPDATE, REFERENCES')
                OR has_table_privilege($1, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN') AS relation`,
      [table],
    );
    expect(rows).toEqual([{ usage: true, create: false, relation: false }]);
  });
});

describe('app_queue', () => {
  it.each([
    ['read', `SELECT * FROM ${table}`],
    ['insert into', `INSERT INTO ${table} (label) VALUES ('a')`],
    ['update', `UPDATE ${table} SET label = 'b'`],
    ['delete from', `DELETE FROM ${table}`],
    ['create in app', `CREATE TABLE app.${run}_queue (id int)`],
    ['create in public', `CREATE TABLE public.${run}_queue (id int)`],
    ['make temporary', `CREATE TEMPORARY TABLE ${run}_queue (id int)`],
    ['open a tenant beside', `SELECT app.open_tenant_transaction(gen_random_uuid(), 'x')`],
    ['open a person beside', 'SELECT app.open_user_transaction(gen_random_uuid())'],
    ['set a tenant beside', `SELECT set_config('app.tenant_id', 'x', true)`],
    ['become the owner of', 'SET ROLE app_owner'],
  ])('cannot %s a table of app_owner', async (_what, sql) => {
    await expect(queue.query(sql)).rejects.toMatchObject(DENIED);
  });

  it('may not even use the schema, nor anything in it', async () => {
    const { rows } = await owner.query(
      `SELECT has_schema_privilege('app_queue', 'app', 'USAGE, CREATE') AS schema,
              has_any_column_privilege('app_queue', $1, 'SELECT, INSERT, UPDATE, REFERENCES')
                OR has_table_privilege('app_queue', $1, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
                AS relation`,
      [table],
    );
    expect(rows).toEqual([{ schema: false, relation: false }]);
  });
});

describe('built-ins that reach other sessions or outlive their transaction', () => {
  const clients = { app_runtime: () => runtime, app_auth: () => auth, app_queue: () => queue };
  /** One statement of each group. A pid of 0 is nobody's: only the privilege is asked about. */
  const calls = [
    'pg_advisory_lock(1)',
    'pg_try_advisory_lock(1, 1)',
    'pg_advisory_lock_shared(1)',
    'pg_advisory_xact_lock(1, 1)',
    'pg_advisory_xact_lock_shared(1)',
    'pg_try_advisory_xact_lock_shared(1, 1)',
    'pg_cancel_backend(0)',
    'pg_terminate_backend(0)',
    `pg_notify('channel', 'x')`,
    `pg_logical_emit_message(false, 'x', 'x')`,
  ];

  it.each(
    (['app_runtime', 'app_auth', 'app_queue'] as const).flatMap((role) =>
      calls.map((call) => [role, call] as const),
    ),
  )('%s cannot call %s', async (role, call) => {
    await expect(clients[role]().query(`SELECT ${call}`)).rejects.toMatchObject(DENIED);
  });

  it.each(['pg_advisory_xact_lock(1)', 'pg_try_advisory_xact_lock(1)'])(
    'app_queue can call %s, which the other two cannot',
    async (call) => {
      await expect(queue.query(`SELECT ${call}`)).resolves.toMatchObject({ rowCount: 1 });
      for (const client of [runtime, auth]) {
        await expect(client.query(`SELECT ${call}`)).rejects.toMatchObject(DENIED);
      }
    },
  );

  it('app_owner locks for the session, and ends nobody', async () => {
    await expect(
      owner.query('SELECT pg_advisory_lock(1), pg_advisory_unlock(1)'),
    ).resolves.toBeDefined();
    await expect(owner.query('SELECT pg_terminate_backend(0)')).rejects.toMatchObject(DENIED);
    await expect(owner.query('SELECT pg_cancel_backend(0)')).rejects.toMatchObject(DENIED);
  });
});
