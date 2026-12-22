/** `createDb`: when there is a `Db` and when there is none, and the role check that is repeated. */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspect } from 'node:util';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, DbCheckError, RuntimeRoleError, type DbConfig } from '../src/bootstrap/index.ts';
import type { Db, TenantTx } from '../src/index.ts';
import { repositoryRoot, type ScratchDb } from '../src/test-support/index.ts';
import { SQL_TEXT_FUNCTIONS, TENANT_OPENER } from '../src/role-assert.ts';
import { prefix } from './database.ts';
import { configFor, contextOf, createSampleDatabase, visibleTenants } from './gate.ts';

let scratch: ScratchDb;
let superuser: pg.Client;

beforeAll(async () => {
  scratch = await createSampleDatabase();
  superuser = await scratch.connect('superuser');
  await superuser.query("SET log_statement = 'none'");
  await superuser.query("SET log_min_error_statement = 'panic'");
});

afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

/** The error, after checking that it gives nothing away and that no connection stays open. */
async function refused(config: DbConfig): Promise<DbCheckError> {
  const connections = async () => {
    const text = 'SELECT FROM pg_stat_activity WHERE datname = $1 AND usename = $2';
    return (await superuser.query(text, [scratch.name, config.user])).rowCount;
  };
  // The pooler may still hold some of an earlier test.
  const before = await connections();
  const error: unknown = await createDb(config).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof DbCheckError)) throw new Error('not refused by a check', { cause: error });
  const shown = inspect(error, { depth: 9, showHidden: true });
  expect(shown).not.toContain(config.password.reveal());
  expect(error.message).not.toContain(config.host);
  await vi.waitFor(async () => {
    expect(await connections()).toBe(before);
  });
  return error;
}

describe('start-up', () => {
  it.each(['pooler', 'direct'] as const)('succeeds as app_runtime: %s', async (via) => {
    const db = await createDb(configFor(scratch.name, { via }));
    expect(await db.withTenantTx(contextOf(db), visibleTenants)).toEqual([]);
    // Nothing on it leads to the connection or the password.
    expect(inspect(db, { depth: 9, showHidden: true })).not.toMatch(/pool|password|host/i);
    expect(Reflect.ownKeys(db)).toEqual([]);
    await db.close();
  });

  it.each([
    ['app_owner', 'owns-schema'],
    ['superuser', 'superuser'],
  ] as const)('is refused as %s', async (role, property) => {
    const error = await refused(configFor(scratch.name, { role, via: 'direct' }));
    expect(error.check).toBe('role');
    expect(error.message).toContain(property);
    expect(error.cause).toBeInstanceOf(RuntimeRoleError);
  });

  it('is refused as app_owner by the pooler itself', async () => {
    const error = await refused(configFor(scratch.name, { role: 'app_owner' }));
    expect(error.check).toBe('connection');
  });

  it('is refused with a wrong password and without a server', async () => {
    const config = configFor(scratch.name, { via: 'direct' });
    const wrong = { ...config, password: new Secret(randomBytes(12).toString('hex')) };
    expect((await refused(wrong)).message).toContain('28P01');
    expect((await refused({ ...config, port: 1 })).message).toContain('ECONNREFUSED');
  });

  it('names the remedy for a database made without our bootstrap, and it works', async () => {
    const old = await createSampleDatabase();
    const admin = await old.connect('superuser');
    try {
      const functions = SQL_TEXT_FUNCTIONS.map((name) => `pg_catalog.${name}`).join(', ');
      await admin.query(`
        DROP FUNCTION ${TENANT_OPENER};
        GRANT EXECUTE ON FUNCTION set_config(text, text, boolean), ${functions} TO PUBLIC;
        GRANT UPDATE ON pg_settings TO PUBLIC`);
      const { message } = await refused(configFor(old.name, { via: 'direct' }));
      expect(message).toContain(`missing-function [${TENANT_OPENER}]`);
      expect(message).toMatch(/initdb\/per-database\/database\.sql .* as a superuser/);
      expect(message).toContain('psql --single-transaction --set ON_ERROR_STOP=1 --file');
      expect(message).toContain('`pnpm db:reset`');

      const file = 'infra/compose/initdb/per-database/database.sql';
      await admin.query(readFileSync(resolve(repositoryRoot, file), 'utf8'));
      await (await createDb(configFor(old.name, { via: 'direct' }))).close();
    } finally {
      await admin.end();
      await old.drop();
    }
  });

  it('names no such remedy for a role that is the problem itself', async () => {
    const { message } = await refused(
      configFor(scratch.name, { role: 'app_owner', via: 'direct' }),
    );
    expect(message).not.toContain('db:reset');
  });

  it('is refused with an error of its own when no transaction can be opened', async () => {
    const drifted = await createSampleDatabase();
    const admin = await drifted.connect('superuser');
    try {
      await admin.query(`ALTER FUNCTION ${TENANT_OPENER} SECURITY INVOKER`);
      const error = await refused(configFor(drifted.name, { via: 'direct' }));
      expect(error.check).toBe('opener');
      expect(error.message).toBe(
        'Database check "opener" failed: no transaction could be opened (SQLSTATE 42501)',
      );
      expect(error.cause).toBeUndefined();
    } finally {
      await admin.end();
      await drifted.drop();
    }
  });

  /** An opener that has the right name and rights, and does something else. */
  const OPENERS: [title: string, body: string][] = [
    ['sets nothing', 'BEGIN END'],
    [
      'sets another tenant',
      `BEGIN
         PERFORM pg_catalog.set_config('app.tenant_id', '${newId()}', true);
         PERFORM pg_catalog.set_config('app.actor_id', actor, true);
       END`,
    ],
    [
      'sets no actor',
      `BEGIN PERFORM pg_catalog.set_config('app.tenant_id', tenant::text, true); END`,
    ],
  ];
  it.each(OPENERS)('is refused, and so is every call, with an opener that %s', async (_, body) => {
    const drifted = await createSampleDatabase();
    const owner = await drifted.connect('app_owner');
    const db = await createDb({ ...configFor(drifted.name, { via: 'direct' }), poolSize: 1 });
    try {
      const pid = (tx: TenantTx) =>
        sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`
          .execute(tx)
          .then(({ rows }) => rows[0]?.pid);
      const before = await db.withTenantTx(contextOf(db), pid);
      const { rows } = await owner.query<{ definition: string }>(
        'SELECT pg_get_functiondef($1::regprocedure) AS definition',
        [TENANT_OPENER],
      );
      await owner.query(`CREATE OR REPLACE FUNCTION app.open_tenant_transaction(tenant uuid, actor text)
        RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$${body}$$`);
      const fn = vi.fn(() => Promise.resolve());
      const error: unknown = await db.withTenantTx(contextOf(db), fn).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: 'DbCheckError', check: 'opener' });
      expect(fn).not.toHaveBeenCalled();
      await expect(createDb(configFor(drifted.name))).rejects.toMatchObject({ check: 'opener' });

      await owner.query(rows[0]?.definition ?? '');
      expect(await db.withTenantTx(contextOf(db), pid)).not.toBe(before);
    } finally {
      await Promise.all([db.close(), owner.end()]);
      await drifted.drop();
    }
  });

  // checks.test.ts has the poolers; this shows that `createDb` asks, and closes what it opened.
  it('is refused when the setting of one client shows up at another', async () => {
    const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
    const leaking: unknown = function (this: pg.Client, ...args: unknown[]) {
      const looks = String(args[0]).includes("current_setting('app.start_up_probe'");
      return looks ? Promise.resolve({ rows: [{ pid: 1, value: 'x' }] }) : query.apply(this, args);
    };
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(leaking as never);
    const error = await refused(configFor(scratch.name, { via: 'direct' }));
    vi.restoreAllMocks();
    expect(error.check).toBe('session-isolation');
    await (await createDb(configFor(scratch.name, { via: 'direct' }))).close();
  });
});

describe('a role of its own', () => {
  const role = `${prefix()}_app`;
  const password = randomBytes(24).toString('hex');
  const as = (sqlText: string) => superuser.query(sqlText.replaceAll('$role', role));
  const own = (): DbConfig => ({
    ...configFor(scratch.name, { via: 'direct' }),
    user: role,
    password: new Secret(password),
    recheckIntervalMs: 60_000,
  });
  const open: Db[] = [];
  const start = async (config: Partial<DbConfig> = {}) => {
    const db = await createDb({ ...own(), ...config });
    open.push(db);
    return db;
  };

  beforeAll(async () => {
    await as(`CREATE ROLE $role LOGIN NOINHERIT PASSWORD '${password}'`);
    await as('GRANT USAGE ON SCHEMA app TO $role');
    await as(`REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM app_runtime;
              GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO $role`);
    await as('GRANT SELECT ON app.leak_sample TO $role');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(open.splice(0).map((db) => db.close()));
    await as('ALTER ROLE $role NOBYPASSRLS');
    await as('ALTER ROLE $role RESET ALL');
  });

  afterAll(async () => {
    await as('DROP OWNED BY $role');
    await as(`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_runtime`);
    await as('DROP ROLE $role');
  });

  it('cannot start with a stored tenant', async () => {
    await as(`ALTER ROLE $role SET app.tenant_id = '00000000-0000-4000-8000-000000000001'`);
    expect((await refused(own())).check).toBe('tenant-setting');
    await as('ALTER ROLE $role RESET ALL');
    await start();
  });

  it('may have the stored settings that the config names, and no others', async () => {
    await as(`ALTER ROLE $role SET statement_timeout = '7s'`);
    expect((await refused(own())).message).toContain('statement_timeout');
    await start({ allowedRoleSettings: ['statement_timeout=7s'] });
    await expect(createDb({ ...own(), allowedRoleSettings: ['row_security=off'] })).rejects.toThrow(
      'may never be allowed',
    );
  });

  // No pooler here to reset the connection: only SET LOCAL ends the context.
  it('passes the repeated check on a used connection, which keeps no tenant', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await start({ poolSize: 1 });
    for (let i = 0; i < 3; i++) {
      await db.withTenantTx(contextOf(db), visibleTenants);
      vi.advanceTimersByTime(60_000);
    }
  });

  // BYPASSRLS works at once, also on a connection that is already open.
  it('is checked again after the interval, by a clock that no setting moves', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await start({ poolSize: 1 });
    const ctx = contextOf(db);
    const run = () => db.withTenantTx(ctx, visibleTenants);
    await run();
    await as('ALTER ROLE $role BYPASSRLS');
    vi.advanceTimersByTime(59_999);
    await run();
    vi.advanceTimersByTime(1);
    const error: unknown = await run().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: 'DbCheckError', check: 'role' });
    expect((error as Error).message).toContain('bypassrls');
    // It stays shut, whatever the time, until the role is right again.
    await expect(run()).rejects.toThrow(DbCheckError);
    await as('ALTER ROLE $role NOBYPASSRLS');
    await run();
  });

  it('is checked on every new connection, whatever the interval', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await start({ poolSize: 1 });
    const ctx = contextOf(db);
    await as('ALTER ROLE $role BYPASSRLS');
    const kill = db.withTenantTx(ctx, async (tx) => {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(tx);
      await superuser.query('SELECT pg_terminate_backend($1, 5000)', [rows[0]?.pid]);
    });
    await expect(kill).rejects.toThrow();
    await expect(db.withTenantTx(ctx, visibleTenants)).rejects.toThrow(DbCheckError);
  });

  it('fails on every connection once it has failed on one', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await start({ poolSize: 2 });
    const ctx = contextOf(db);
    const hold = () => {
      const release = Promise.withResolvers<undefined>();
      const started = Promise.withResolvers<undefined>();
      const done = db.withTenantTx(ctx, async () => {
        started.resolve(undefined);
        await release.promise;
      });
      return { started: started.promise, finish: () => (release.resolve(undefined), done) };
    };
    // Both connections pass the check, the second one half an interval later.
    const first = hold();
    await first.started;
    vi.advanceTimersByTime(30_000);
    const second = hold();
    await second.started;
    await second.finish();
    await first.finish();
    await as('ALTER ROLE $role BYPASSRLS');
    vi.advanceTimersByTime(30_000);
    // The pool hands out the last one returned first: due now. The other is not due yet.
    await expect(db.withTenantTx(ctx, visibleTenants)).rejects.toThrow(DbCheckError);
    await expect(db.withTenantTx(ctx, visibleTenants)).rejects.toThrow(DbCheckError);
  });
});
