/**
 * What the Fastify instance itself refuses and how it is set up. Nothing outside server.ts holds
 * it, so this test takes it from the constructor.
 */
import type { Db } from '@aibos/db';
import { defineRoute } from '@aibos/registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildServer, type HttpConfig } from './server.ts';

/** The part of the instance that these tests use. */
interface Instance {
  get(url: string, handler: () => string): unknown;
  post(url: string, handler: () => string): unknown;
  head(url: string, handler: () => string): unknown;
  options(url: string, handler: () => string): unknown;
  all(url: string, handler: () => string): unknown;
  route(options: { method: string; url: string; handler: () => string }): unknown;
  register(plugin: (child: Instance) => Promise<void>, options: { prefix: string }): unknown;
  setNotFoundHandler(handler: () => string): void;
  setErrorHandler(handler: () => string): void;
  addHook(
    name: 'onResponse',
    hook: (request: { ip: string }, reply: unknown, done: () => void) => void,
  ): void;
  ready(): Promise<unknown>;
  inject(options: { url: string }): Promise<{ statusCode: number }>;
  readonly server: { requestTimeout: number; headersTimeout: number; timeout: number };
}

const made = vi.hoisted((): unknown[] => []);
vi.mock('fastify', async (original) => {
  const module = await original<{ default: (...args: unknown[]) => unknown }>();
  return {
    ...module,
    default: (...args: unknown[]) => {
      const app = module.default(...args);
      made.push(app);
      return app;
    },
  };
});

const CONFIG: HttpConfig = {
  bodyLimitBytes: 100,
  maxJsonDepth: 2,
  headersTimeoutMs: 1_000,
  requestTimeoutMs: 2_000,
  portTimeoutMs: 3_000,
  transactionTimeoutMs: 4_000,
  handlerMarginMs: 15_000,
  trustedProxies: [],
  allowedOrigins: ['https://app.example.test'],
  requestsPerMinute: 100_000,
  denialsPerMinute: 100_000,
};

function build(config: Partial<HttpConfig> = {}) {
  const none = () => Promise.resolve(null);
  const server = buildServer({
    routes: [
      defineRoute({
        id: 'sample.open',
        method: 'GET',
        path: '/api/v1/open',
        access: { kind: 'public', reason: 'test' },
        response: z.strictObject({}),
        handler: () => ({}),
      }),
    ],
    ports: {
      sessions: { resolve: none },
      tenants: { resolve: none },
      limited: () => Promise.resolve(),
      policy: {
        assertServes: () => undefined,
        authorize: () => Promise.resolve({ allowed: false, reason: 'no' }),
      },
      db: {} as Db,
      log: () => undefined,
    },
    config: { ...CONFIG, ...config },
  });
  return { server, app: made.at(-1) as Instance };
}

const handler = () => 'bypass';

describe('a route added to the instance stops the start-up', () => {
  it.each<[string, (app: Instance) => unknown]>([
    ['get', (app) => app.get('/api/v1/bypass', handler)],
    ['post', (app) => app.post('/api/v1/bypass', handler)],
    ['head', (app) => app.head('/api/v1/open', handler)],
    ['options', (app) => app.options('/api/v1/open', handler)],
    ['all', (app) => app.all('/api/v1/bypass', handler)],
    ['route', (app) => app.route({ method: 'GET', url: '/api/v1/bypass', handler })],
  ])('by %s', async (_, add) => {
    const { app } = build();
    expect(() => add(app)).toThrow('not declared with defineRoute');
    expect((await app.inject({ url: '/api/v1/bypass' })).statusCode).toBe(404);
  });

  it.each(['', '/api/v1/plugin'])('by a plugin with the prefix "%s"', async (prefix) => {
    const { app } = build();
    void app.register(
      async (child) => {
        await Promise.resolve();
        child.get('/bypass', handler);
      },
      { prefix },
    );
    await expect(app.ready()).rejects.toThrow('not declared with defineRoute');
  });

  it('by a not-found handler of a plugin', async () => {
    const { app } = build();
    void app.register(
      async (child) => {
        await Promise.resolve();
        child.setNotFoundHandler(handler);
      },
      { prefix: '/api/v1/plugin' },
    );
    await expect(app.ready()).rejects.toThrow('not-found handler is fixed');
  });

  it('while the declared routes start', async () => {
    const { app, server } = build();
    await app.ready();
    await server.close();
  });

  it('takes no second error handler', () => {
    const { app } = build();
    expect(() => {
      app.setErrorHandler(handler);
    }).toThrow('already set');
  });

  it('has the limits of the config', () => {
    const { app } = build();
    expect(app.server.requestTimeout).toBe(2_000);
    expect(app.server.headersTimeout).toBe(1_000);
    // An idle socket outlives any request on it.
    expect(app.server.timeout).toBeGreaterThan(2_000 + 3_000 + 4_000 + 15_000);
  });
});

describe('the address of a client', () => {
  const servers: ReturnType<typeof build>['server'][] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it.each([
    [[], '127.0.0.1'],
    [['127.0.0.1'], '203.0.113.7'],
    [['192.0.2.1'], '127.0.0.1'],
  ])('with the trusted proxies %j is %s', async (trustedProxies, expected) => {
    const { server, app } = build({ trustedProxies });
    servers.push(server);
    let seen: string | undefined;
    app.addHook('onResponse', (request, _, done) => {
      seen = request.ip;
      done();
    });
    const port = await server.listen({ host: '127.0.0.1', port: 0 });
    await fetch(`http://127.0.0.1:${String(port)}/api/v1/open`, {
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });
    await expect.poll(() => seen).toBe(expected);
  });
});
