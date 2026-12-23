/** `db.ping()`: the readiness signal, for a process that has no tenant to open a transaction for. */
import { Secret } from '@aibos/config';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Socket } from 'node:net';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, DbCheckError, type DbConfig } from '../src/bootstrap/index.ts';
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
    const config = configFor(scratch.name, { via: 'direct' });
    let silent = false;
    const sockets: Socket[] = [];
    // Between the two: once silent, it takes what the client sends and passes nothing on.
    const proxy = createServer((client) => {
      const server = connect(config.port, config.host);
      sockets.push(client, server);
      client.on('data', (data) => silent || server.write(data));
      server.on('data', (data) => client.write(data));
      for (const socket of [client, server]) socket.on('error', () => undefined);
      client.on('close', () => server.destroy());
    });
    await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
    const { port } = proxy.address() as { port: number };
    const db = await createDb({ ...config, host: '127.0.0.1', port, poolSize: 1 });
    try {
      await db.ping();
      silent = true;
      await expect(db.ping()).rejects.toThrow(DbCheckError);
      silent = false;
      await db.ping();
    } finally {
      await db.close();
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  }, 20_000);

  it('fails when the server is gone', async () => {
    const own = await createSampleDatabase();
    const db = await createDb(configFor(own.name, { via: 'direct' }));
    await db.ping();
    await own.drop();
    await expect(db.ping()).rejects.toThrow(DbCheckError);
    await db.close();
  });
});
