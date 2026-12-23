/**
 * `ping()` of both kinds of `Db`: the readiness signal, for a process that has no tenant to open a
 * transaction for. And what the role check does with a connection that no longer answers.
 */
import { Secret } from '@aibos/config';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Socket } from 'node:net';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAuthDb,
  createDb,
  DbCheckError,
  POOL_WAIT_MS,
  type AuthDb,
  type DbConfig,
} from '../src/bootstrap/index.ts';
import type { Db } from '../src/index.ts';
import { TENANT_OPENER, USER_OPENER } from '../src/role-assert.ts';
import type { ScratchDb } from '../src/test-support/index.ts';
import { prefix } from './database.ts';
import {
  configFor,
  contextOf,
  createRealDatabase,
  createSampleDatabase,
  newUserId,
} from './gate.ts';

const nothing = () => Promise.resolve();
/** The two gates run on the same code; every case below runs for each. */
const TENANTS = {
  kind: 'Db',
  role: 'app_runtime' as const,
  opener: TENANT_OPENER,
  open: (config: DbConfig): Promise<Db | AuthDb> => createDb(config),
  inside: (db: Db | AuthDb, fn: () => Promise<void> = nothing) =>
    (db as Db).withTenantTx(contextOf(db as Db), fn),
};
const PEOPLE = {
  kind: 'AuthDb',
  role: 'app_auth' as const,
  opener: USER_OPENER,
  open: (config: DbConfig): Promise<Db | AuthDb> => createAuthDb(config),
  inside: (db: Db | AuthDb, fn: () => Promise<void> = nothing) =>
    (db as AuthDb).withUserTx(newUserId(), fn),
};

let scratch: ScratchDb;
let superuser: pg.Client;

beforeAll(async () => {
  scratch = await createSampleDatabase();
  superuser = await scratch.connect('superuser');
});

afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

/**
 * A proxy between the gate and the server. `silence` makes the connections that are open now take
 * what the client sends and pass nothing on, for good; later ones work.
 */
async function silencing(role: 'app_runtime' | 'app_auth', database = scratch.name) {
  const config = configFor(database, { role, via: 'direct' });
  const silent = new Set<Socket>();
  const open: Socket[] = [];
  const proxy = createServer((client) => {
    const server = connect(config.port, config.host);
    open.push(client, server);
    client.on('data', (data) => silent.has(client) || server.write(data));
    server.on('data', (data) => client.write(data));
    for (const socket of [client, server]) socket.on('error', () => undefined);
    client.on('close', () => server.destroy());
  });
  await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
  const { port } = proxy.address() as { port: number };
  return {
    config: { ...config, host: '127.0.0.1', port },
    silence: () => {
      for (const socket of open) silent.add(socket);
    },
    close: () => {
      for (const socket of open) socket.destroy();
      proxy.close();
    },
  };
}

describe.each([TENANTS, PEOPLE])('ping of a $kind', ({ role: login, opener, open, inside }) => {
  it.each(['pooler', 'direct'] as const)(
    'resolves with no value, again and again: %s',
    async (via) => {
      const db = await open({ ...configFor(scratch.name, { role: login, via }), poolSize: 1 });
      for (let i = 0; i < 3; i++) await expect(db.ping()).resolves.toBeUndefined();
      await db.close();
      await expect(db.ping()).rejects.toThrow(DbCheckError);
    },
  );

  it('is refused inside an open transaction', async () => {
    const db = await open(configFor(scratch.name, { role: login, via: 'direct' }));
    await expect(inside(db, () => db.ping())).rejects.toMatchObject({
      name: 'TenantTxRefusedError',
    });
    await db.close();
  });

  it('fails once the role no longer passes the check, and recovers with it', async () => {
    const role = `${prefix()}_ping`;
    const password = randomBytes(24).toString('hex');
    const as = (text: string) => superuser.query(text.replaceAll('$role', role));
    await as(`CREATE ROLE $role LOGIN NOINHERIT PASSWORD '${password}'`);
    await as('GRANT USAGE ON SCHEMA app TO $role');
    await as(`REVOKE EXECUTE ON FUNCTION ${opener} FROM ${login};
              GRANT EXECUTE ON FUNCTION ${opener} TO $role`);
    const config: DbConfig = {
      ...configFor(scratch.name, { via: 'direct' }),
      user: role,
      password: new Secret(password),
    };
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await open({ ...config, poolSize: 1 });
    try {
      await db.ping();
      await as('ALTER ROLE $role BYPASSRLS');
      vi.advanceTimersByTime(60_000);
      await expect(db.ping()).rejects.toMatchObject({ name: 'DbCheckError', check: 'role' });
      await expect(db.ping()).rejects.toMatchObject({ check: 'role' });
      await as('ALTER ROLE $role NOBYPASSRLS');
      await expect(db.ping()).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
      await db.close();
      await as('DROP OWNED BY $role');
      await as(`GRANT EXECUTE ON FUNCTION ${opener} TO ${login}`);
      await as('DROP ROLE $role');
    }
  });

  it('gives up on a connection that has gone silent', async () => {
    const proxy = await silencing(login);
    const db = await open({ ...proxy.config, poolSize: 1 });
    try {
      await db.ping();
      proxy.silence();
      await expect(db.ping()).rejects.toThrow(DbCheckError);
      await db.ping();
    } finally {
      await db.close();
      proxy.close();
    }
  }, 20_000);

  // The check's own statement is what never returns here.
  it.each<[string, (db: Db | AuthDb) => Promise<unknown>]>([
    ['ping', (db) => db.ping()],
    ['a transaction', (db) => inside(db)],
  ])(
    'ends a role check on a silent connection for %s, and drops the connection',
    async (_, call) => {
      const proxy = await silencing(login);
      vi.useFakeTimers({ toFake: ['performance'] });
      const db = await open({ ...proxy.config, poolSize: 1 });
      try {
        await db.ping();
        vi.advanceTimersByTime(60_000);
        proxy.silence();
        const started = Date.now();
        await expect(call(db)).rejects.toMatchObject({ name: 'DbCheckError', check: 'connection' });
        expect(Date.now() - started).toBeLessThan(8_000);
        // The network is back for new connections; the silent one must not be handed out again.
        await call(db);
      } finally {
        vi.useRealTimers();
        await db.close();
        proxy.close();
      }
    },
    20_000,
  );

  it('fails when the server is gone', async () => {
    const own = await createSampleDatabase();
    const db = await open(configFor(own.name, { role: login, via: 'direct' }));
    await db.ping();
    await own.drop();
    await expect(db.ping()).rejects.toThrow(DbCheckError);
    await db.close();
  });
});

describe('the two pools of one process', () => {
  it('are pinged inside no transaction of either', async () => {
    const db = await createDb(configFor(scratch.name, { via: 'direct' }));
    const people = await createAuthDb(configFor(scratch.name, { role: 'app_auth', via: 'direct' }));
    try {
      const refused = { name: 'TenantTxRefusedError' };
      await expect(TENANTS.inside(db, () => people.ping())).rejects.toMatchObject(refused);
      await expect(PEOPLE.inside(people, () => db.ping())).rejects.toMatchObject(refused);
      await expect(people.withAuthTx(() => db.ping())).rejects.toMatchObject(refused);
      await Promise.all([db.ping(), people.ping()]);
    } finally {
      await Promise.all([db.close(), people.close()]);
    }
  });

  it('wait for a connection for as long as they say', () => {
    expect(POOL_WAIT_MS).toBe(10_000);
  });
});

/** The look at the tables and the time limit are parts of one check, repeated for either role. */
describe.each([TENANTS, PEOPLE])('the repeated role check of a $kind', ({ role, open, inside }) => {
  it('refuses a table that has drifted, and a connection that has gone silent', async () => {
    const real = await createRealDatabase();
    const owner = await real.connect('app_owner');
    const proxy = await silencing(role, real.name);
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await open({ ...proxy.config, poolSize: 1 });
    try {
      await owner.query('ALTER TABLE app.membership DISABLE ROW LEVEL SECURITY');
      await inside(db);
      vi.advanceTimersByTime(60_000);
      for (const call of [() => inside(db), () => db.ping()]) {
        const error: unknown = await call().catch((reason: unknown) => reason);
        expect(error).toMatchObject({ name: 'DbCheckError', check: 'role' });
        expect((error as Error).message).toContain('rls-disabled [app.membership]');
      }
      await owner.query('ALTER TABLE app.membership ENABLE ROW LEVEL SECURITY');
      await inside(db);

      vi.advanceTimersByTime(60_000);
      proxy.silence();
      const started = Date.now();
      await expect(inside(db)).rejects.toMatchObject({ name: 'DbCheckError', check: 'connection' });
      expect(Date.now() - started).toBeLessThan(8_000);
      await inside(db);
      await db.ping();
    } finally {
      vi.useRealTimers();
      await Promise.all([db.close(), owner.end()]);
      proxy.close();
      await real.drop();
    }
  }, 60_000);
});
