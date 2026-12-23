/** `/health/ready` after a connection went silent in the middle of a role check. */
import { Secret } from '@aibos/config';
import type { Db } from '@aibos/db';
import { createDb } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import { connect, createServer, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { healthRoutes } from '../src/http/health.ts';
import { buildServer } from '../src/http/server.ts';

let scratch: ScratchDb;

beforeAll(async () => {
  scratch = await createScratchDatabase();
});

afterAll(async () => {
  await scratch.drop();
});

describe('readiness', () => {
  it('recovers at the next probe once the network is back', async () => {
    const target = localConnection({ role: 'app_runtime', database: scratch.name, via: 'direct' });
    const { host = '', port = 0, user = '', password } = target;
    const open: Socket[] = [];
    const silent = new Set<Socket>();
    // What is silenced stays silent; a new connection gets through.
    const proxy = createServer((client) => {
      const server = connect(port, host);
      open.push(client, server);
      client.on('data', (data) => silent.has(client) || server.write(data));
      server.on('data', (data) => client.write(data));
      for (const socket of [client, server]) socket.on('error', () => undefined);
      client.on('close', () => server.destroy());
    });
    await new Promise<void>((listening) => proxy.listen(0, '127.0.0.1', listening));
    const db: Db = await createDb({
      ...{ host: '127.0.0.1', port: (proxy.address() as { port: number }).port, user },
      ...{ database: scratch.name, password: new Secret(password as string) },
      poolSize: 1,
      // Every probe checks the role again.
      recheckIntervalMs: 1,
    });
    const none = () => Promise.resolve(null);
    const server = buildServer({
      routes: healthRoutes({ ping: () => db.ping(), log: () => undefined }),
      ports: {
        sessions: { resolve: none },
        tenants: { resolve: none },
        limited: () => Promise.resolve(),
        policy: {
          assertServes: () => undefined,
          authorize: () => Promise.resolve({ allowed: false, reason: 'no' }),
        },
        db,
        log: () => undefined,
      },
      config: {
        bodyLimitBytes: 100,
        maxJsonDepth: 2,
        headersTimeoutMs: 1_000,
        requestTimeoutMs: 1_000,
        portTimeoutMs: 1_000,
        transactionTimeoutMs: 60_000,
        handlerMarginMs: 15_000,
        trustedProxies: [],
        allowedOrigins: ['https://app.example.test'],
        requestsPerMinute: 100_000,
        denialsPerMinute: 100_000,
      },
    });
    const ready = async () => (await server.inject({ url: '/api/v1/health/ready' })).statusCode;
    try {
      expect(await ready()).toBe(200);
      for (const socket of open) silent.add(socket);
      expect(await ready()).toBe(503);
      expect(await ready()).toBe(200);
    } finally {
      await server.close();
      await db.close();
      for (const socket of open) socket.destroy();
      proxy.close();
    }
  });
});
