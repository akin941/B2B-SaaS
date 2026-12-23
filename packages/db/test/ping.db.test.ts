/** `db.ping()`: the readiness signal, for a process that has no tenant to open a transaction for. */
import { Secret } from '@aibos/config';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Socket } from 'node:net';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, DbCheckError, type DbConfig } from '../src/bootstrap/index.ts';
import type { Db } from '../src/index.ts';
import { TENANT_OPENER } from '../src/role-assert.ts';
import type { ScratchDb } from '../src/test-support/index.ts';
import { prefix } from './database.ts';
import { configFor, contextOf, createSampleDatabase } from './gate.ts';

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
async function silencing() {
  const config = configFor(scratch.name, { via: 'direct' });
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

describe('ping', () => {
  it.each(['pooler', 'direct'] as const)(
    'resolves with no value, again and again: %s',
    async (via) => {
      const db = await createDb({ ...configFor(scratch.name, { via }), poolSize: 1 });
      for (let i = 0; i < 3; i++) await expect(db.ping()).resolves.toBeUndefined();
      await db.close();
      await expect(db.ping()).rejects.toThrow(DbCheckError);
    },
  );

  it('is refused inside an open transaction', async () => {
    const db = await createDb(configFor(scratch.name, { via: 'direct' }));
    await expect(db.withTenantTx(contextOf(db), () => db.ping())).rejects.toMatchObject({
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
    await as(`REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM app_runtime;
              GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO $role`);
    const config: DbConfig = {
      ...configFor(scratch.name, { via: 'direct' }),
      user: role,
      password: new Secret(password),
    };
    vi.useFakeTimers({ toFake: ['performance'] });
    const db = await createDb({ ...config, poolSize: 1 });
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
      await as(`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_runtime`);
      await as('DROP ROLE $role');
    }
  });

  it('gives up on a connection that has gone silent', async () => {
    const proxy = await silencing();
    const db = await createDb({ ...proxy.config, poolSize: 1 });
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
  it.each<[string, (db: Db) => Promise<unknown>]>([
    ['ping', (db) => db.ping()],
    ['withTenantTx', (db) => db.withTenantTx(contextOf(db), () => Promise.resolve())],
  ])(
    'ends a role check on a silent connection for %s, and drops the connection',
    async (_, call) => {
      const proxy = await silencing();
      vi.useFakeTimers({ toFake: ['performance'] });
      const db = await createDb({ ...proxy.config, poolSize: 1 });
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
    const db = await createDb(configFor(own.name, { via: 'direct' }));
    await db.ping();
    await own.drop();
    await expect(db.ping()).rejects.toThrow(DbCheckError);
    await db.close();
  });
});
