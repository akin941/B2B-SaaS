import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, connectAs, password, prefix } from './database.ts';

const run = prefix();
const table = `app.${run}_item`;
const DENIED = { code: '42501' };
let owner: pg.Client;
let runtime: pg.Client;
let auth: pg.Client;

beforeAll(async () => {
  owner = await connect('app_owner');
  runtime = await connect('app_runtime');
  auth = await connect('app_auth');
  await owner.query(`CREATE TABLE ${table} (id serial PRIMARY KEY, label text NOT NULL)`);
  await owner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  await owner.query(`CREATE POLICY all_rows ON ${table} USING (true) WITH CHECK (true)`);
});

afterAll(async () => {
  await owner.query(`DROP TABLE IF EXISTS ${table}`);
  await Promise.all([owner.end(), runtime.end(), auth.end()]);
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
      { rolname: 'app_runtime', rolinherit: false, ...plain },
    ]);
  });

  it('cannot log in from the host with a wrong password', async () => {
    for (const user of ['postgres', 'app_owner', 'app_runtime', 'app_auth']) {
      await expect(connectAs({ user, password: 'wrong' })).rejects.toMatchObject({
        code: '28P01',
      });
    }
  });

  it('other than the application roles cannot use the pooler', async () => {
    for (const role of ['postgres', 'app_owner'] as const) {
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

  it('has no privilege on the schema or the table', async () => {
    const { rows } = await auth.query(
      `SELECT has_schema_privilege('app', 'USAGE, CREATE') AS schema,
              (SELECT count(*)::int FROM pg_class c, aclexplode(c.relacl) a
               WHERE a.grantee = current_user::regrole) AS relations`,
    );
    expect(rows).toEqual([{ schema: false, relations: 0 }]);
  });
});
