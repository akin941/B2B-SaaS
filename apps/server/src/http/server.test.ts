/** The guard, the bypasses and what leaves the server, with stub ports and no database. */
import { AppError, ErrorBody, newId, TenantContext, type ErrorCode } from '@aibos/contracts';
import { TenantTxAbortedError, TenantTxRefusedError, type Db } from '@aibos/db';
import { DbCheckError } from '@aibos/db/bootstrap';
import { defineRoute, type RouteDefinition } from '@aibos/registry';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { LogEntry } from './log.ts';
import {
  buildServer,
  REQUEST_MARGIN_MS,
  requestTimeoutMs,
  type HttpConfig,
  type ServerPorts,
} from './server.ts';

const CONFIG: HttpConfig = {
  bodyLimitBytes: 2_000,
  maxJsonDepth: 8,
  headersTimeoutMs: 10_000,
  transactionTimeoutMs: 60_000,
  trustedProxies: [],
};

const userId = newId();
const session = { userId, sessionId: 'session-1' };
const contextFor = (requestId: string, change: object = {}) =>
  TenantContext.parse({
    tenantId: newId(),
    actor: { type: 'human', userId, membershipId: newId() },
    requestId,
    ...change,
  });
const db = {} as Db;

/** Ports that let everything through; a test changes the one it is about. */
function ports(change: Partial<Record<keyof ServerPorts, unknown>> = {}) {
  const logs: LogEntry[] = [];
  const all = {
    sessions: { resolve: () => Promise.resolve(session) },
    tenants: {
      resolve: ({ requestId }: { requestId: string }) => Promise.resolve(contextFor(requestId)),
    },
    policy: { authorize: () => Promise.resolve({ allowed: true, reason: 'test' }) },
    db,
    log: (entry: LogEntry) => logs.push(entry),
    ...change,
  } as ServerPorts;
  return { all, logs };
}

/** One route of each kind, and a count of the handlers that ran. */
function sample() {
  const calls: { kind: string; args: Record<string, unknown> }[] = [];
  const Ok = z.strictObject({ ok: z.boolean() });
  const run = (kind: string) => (args: object) => {
    calls.push({ kind, args: args as Record<string, unknown> });
    return { ok: true };
  };
  const routes = [
    defineRoute({
      id: 'sample.public',
      method: 'POST',
      path: '/api/v1/public',
      access: { kind: 'public', reason: 'test' },
      body: z.strictObject({ name: z.string().optional() }),
      response: Ok,
      handler: run('public'),
    }),
    defineRoute({
      id: 'sample.session',
      method: 'GET',
      path: '/api/v1/session',
      access: { kind: 'session' },
      response: Ok,
      handler: run('session'),
    }),
    defineRoute({
      id: 'sample.tenant',
      method: 'POST',
      path: '/api/v1/tenant/:accountId',
      access: { kind: 'tenant', permission: 'sample.account.read' },
      params: z.strictObject({ accountId: z.string() }),
      query: z.strictObject({ limit: z.coerce.number().int().max(100).default(10) }),
      body: z.strictObject({ name: z.string().max(10), tags: z.array(z.string()).optional() }),
      resourceIds: [{ in: 'params', field: 'accountId' }],
      response: Ok,
      handler: run('tenant'),
    }),
  ];
  return { routes, calls };
}

const tenantRequest = { method: 'POST', url: '/api/v1/tenant/a1', payload: { name: 'n' } } as const;

function server(change: Parameters<typeof ports>[0] = {}, config: Partial<HttpConfig> = {}) {
  const { routes, calls } = sample();
  const { all, logs } = ports(change);
  const app = buildServer({ routes, ports: all, config: { ...CONFIG, ...config } });
  return { app, calls, logs };
}

/** A route that answers with whatever `handler` does, open to all. */
const open = (
  handler: () => unknown,
  response: z.ZodType = z.strictObject({
    name: z.string(),
    inner: z.strictObject({ n: z.number() }).optional(),
    list: z.array(z.strictObject({ n: z.number() })).optional(),
  }),
): RouteDefinition =>
  defineRoute({
    id: 'sample.open',
    method: 'GET',
    path: '/api/v1/open',
    access: { kind: 'public', reason: 'test' },
    response,
    handler,
  });

function serving(route: RouteDefinition, change: Partial<HttpConfig> = {}) {
  const { all, logs } = ports();
  const app = buildServer({ routes: [route], ports: all, config: { ...CONFIG, ...change } });
  return { app, logs };
}

type Reply = Awaited<ReturnType<ReturnType<typeof server>['app']['inject']>>;

/** The body is that of an error, and has nothing else. */
function expectError(reply: Reply, status: number, code: ErrorCode) {
  expect(reply.statusCode).toBe(status);
  const { error } = ErrorBody.parse(reply.json());
  expect(error.code).toBe(code);
  return error;
}

describe('the guard matrix', () => {
  const none = () => Promise.resolve(null);
  const boom = () => Promise.reject(new Error('canary-port'));
  const sync = () => {
    throw new Error('canary-port');
  };
  const answer = (value: unknown) => () => Promise.resolve(value);

  it.each(['tenant', 'session', 'public'])('allows the legitimate request: %s', async (kind) => {
    const { app, calls } = server();
    const request =
      kind === 'tenant'
        ? tenantRequest
        : kind === 'session'
          ? { url: '/api/v1/session' }
          : { method: 'POST' as const, url: '/api/v1/public', payload: {} };
    const reply = await app.inject(request);
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual({ ok: true });
    expect(calls.map((call) => call.kind)).toEqual([kind]);
  });

  it('gives the handler what its access says, and no more', async () => {
    const { app, calls } = server();
    await app.inject(tenantRequest);
    await app.inject({ url: '/api/v1/session' });
    await app.inject({ method: 'POST', url: '/api/v1/public', payload: {} });
    expect(calls.map(({ args }) => Object.keys(args).sort())).toEqual([
      ['ctx', 'db', 'input', 'requestId'],
      ['input', 'requestId', 'session'],
      ['input', 'requestId'],
    ]);
    expect(calls[0]?.args['db']).toBe(db);
    expect(calls[0]?.args['input']).toEqual({
      params: { accountId: 'a1' },
      query: { limit: 10 },
      body: { name: 'n' },
    });
  });

  it('passes on the very context object the resolver made', async () => {
    let made: TenantContext | undefined;
    const resolve = ({ requestId }: { requestId: string }) => {
      made = contextFor(requestId);
      return Promise.resolve(made);
    };
    const { app, calls } = server({ tenants: { resolve } });
    await app.inject(tenantRequest);
    expect(calls[0]?.args['ctx']).toBe(made);
  });

  it.each<[string, Parameters<typeof ports>[0], number, ErrorCode]>([
    ['no session', { sessions: { resolve: none } }, 401, 'UNAUTHENTICATED'],
    ['a throwing session port', { sessions: { resolve: boom } }, 401, 'UNAUTHENTICATED'],
    ['a session port that throws at once', { sessions: { resolve: sync } }, 401, 'UNAUTHENTICATED'],
    ['an undefined session', { sessions: { resolve: answer(undefined) } }, 401, 'UNAUTHENTICATED'],
    [
      'a session without a user',
      { sessions: { resolve: answer({ sessionId: 's' }) } },
      401,
      'UNAUTHENTICATED',
    ],
    ['a session that is true', { sessions: { resolve: answer(true) } }, 401, 'UNAUTHENTICATED'],
    ['no tenant context', { tenants: { resolve: none } }, 403, 'FORBIDDEN'],
    ['a throwing tenant port', { tenants: { resolve: boom } }, 403, 'FORBIDDEN'],
    ['an empty context', { tenants: { resolve: answer({}) } }, 403, 'FORBIDDEN'],
    [
      'a context of another request',
      { tenants: { resolve: () => Promise.resolve(contextFor(newId())) } },
      403,
      'FORBIDDEN',
    ],
    [
      'a context of another person',
      {
        tenants: {
          resolve: ({ requestId }: { requestId: string }) =>
            Promise.resolve(
              contextFor(requestId, {
                actor: { type: 'human', userId: newId(), membershipId: newId() },
              }),
            ),
        },
      },
      403,
      'FORBIDDEN',
    ],
    [
      'a context of the system',
      {
        tenants: {
          resolve: ({ requestId }: { requestId: string }) =>
            Promise.resolve(contextFor(requestId, { actor: { type: 'system', name: 'x' } })),
        },
      },
      403,
      'FORBIDDEN',
    ],
    [
      'a denied permission',
      { policy: { authorize: answer({ allowed: false, reason: 'canary-reason' }) } },
      403,
      'FORBIDDEN',
    ],
    ['a throwing policy', { policy: { authorize: boom } }, 403, 'FORBIDDEN'],
    ['a policy that answers true', { policy: { authorize: answer(true) } }, 403, 'FORBIDDEN'],
    ['a policy that answers nothing', { policy: { authorize: none } }, 403, 'FORBIDDEN'],
    [
      'a decision of "yes"',
      { policy: { authorize: answer({ allowed: 'yes', reason: 'x' }) } },
      403,
      'FORBIDDEN',
    ],
    [
      'a decision without a reason',
      { policy: { authorize: answer({ allowed: true }) } },
      403,
      'FORBIDDEN',
    ],
  ])('refuses with %s, and runs no handler', async (_, change, status, code) => {
    const { app, calls } = server(change);
    const reply = await app.inject(tenantRequest);
    expectError(reply, status, code);
    expect(calls).toEqual([]);
    expect(reply.body).not.toContain('canary');
  });

  it('asks the policy for the permission of the route, in the context of the tenant', async () => {
    const asked: { permission: string; ctx: TenantContext }[] = [];
    const authorize = (request: (typeof asked)[number]) => {
      asked.push(request);
      return Promise.resolve({ allowed: true, reason: 'x' });
    };
    const { app, calls } = server({ policy: { authorize } });
    await app.inject(tenantRequest);
    expect(asked).toEqual([{ permission: 'sample.account.read', ctx: calls[0]?.args['ctx'] }]);
  });

  it('a session route needs a session, and no tenant', async () => {
    const refusing = { resolve: boom };
    const { app, calls } = server({ tenants: refusing, policy: { authorize: boom } });
    expect((await app.inject({ url: '/api/v1/session' })).statusCode).toBe(200);
    const without = server({ sessions: { resolve: none } });
    expectError(await without.app.inject({ url: '/api/v1/session' }), 401, 'UNAUTHENTICATED');
    expect([calls.length, without.calls.length]).toEqual([1, 0]);
  });

  it('a public route asks no port', async () => {
    const { app, calls } = server({
      sessions: { resolve: boom },
      tenants: { resolve: boom },
      policy: { authorize: boom },
    });
    const reply = await app.inject({ method: 'POST', url: '/api/v1/public', payload: {} });
    expect(reply.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('says nothing about the body to who may not call', async () => {
    const { app, calls } = server({ sessions: { resolve: none } });
    const reply = await app.inject({ ...tenantRequest, payload: { unknown: 1 } });
    expectError(reply, 401, 'UNAUTHENTICATED');
    expect(calls).toEqual([]);
  });

  it.each(['sessions', 'tenants', 'policy'] as const)(
    'refuses as temporary when the %s port finds no connection',
    async (port) => {
      const busy = () => Promise.reject(new DbCheckError('connection', 'canary-host'));
      const method = port === 'policy' ? 'authorize' : 'resolve';
      const { app, calls } = server({ [port]: { [method]: busy } });
      const reply = await app.inject(tenantRequest);
      expectError(reply, 503, 'UNAVAILABLE');
      expect(reply.headers['retry-after']).toBe('5');
      expect(reply.body).not.toContain('canary');
      expect(calls).toEqual([]);
    },
  );

  it('hands a session resolver the headers and the request id, never the body', async () => {
    const seen: object[] = [];
    const resolve = (request: object) => {
      seen.push(request);
      return Promise.resolve(session);
    };
    const { app } = server({ sessions: { resolve } });
    await app.inject(tenantRequest);
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(['headers', 'requestId']);
  });
});

describe('a route added any other way stops the start-up', () => {
  const handler = () => 'bypass';

  it.each<[string, (app: ReturnType<typeof server>['app']) => unknown]>([
    ['fastify.get', (app) => app.get('/api/v1/bypass', handler)],
    ['fastify.post', (app) => app.post('/api/v1/bypass', handler)],
    ['fastify.head', (app) => app.head('/api/v1/session', handler)],
    ['fastify.options', (app) => app.options('/api/v1/session', handler)],
    ['fastify.all', (app) => app.all('/api/v1/bypass', handler)],
    ['fastify.route', (app) => app.route({ method: 'GET', url: '/api/v1/bypass', handler })],
  ])('%s', async (_, add) => {
    const { app } = server();
    expect(() => add(app)).toThrow('not declared with defineRoute');
    // Nothing was added.
    expect((await app.inject({ url: '/api/v1/bypass' })).statusCode).toBe(404);
  });

  it.each(['', '/api/v1/plugin'])('a plugin with the prefix "%s"', async (prefix) => {
    const { app } = server();
    void app.register(
      async (child) => {
        await Promise.resolve();
        child.get('/bypass', handler);
      },
      { prefix },
    );
    await expect(app.ready()).rejects.toThrow('not declared with defineRoute');
  });

  it('a not-found handler of a plugin', async () => {
    const { app } = server();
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
    const { app } = server();
    await app.ready();
    await app.close();
  });

  it('has no HEAD route beside a GET route', async () => {
    const { app, calls } = server();
    const reply = await app.inject({ method: 'HEAD', url: '/api/v1/session' });
    expect(reply.statusCode).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each<[string, () => RouteDefinition[], string]>([
    ['two routes with one id', () => [open(() => ({})), { ...open(() => ({})) }], 'defineRoute'],
    [
      'a hand-made route',
      () => [{ ...open(() => ({})), access: { kind: 'session' } }],
      'not made by defineRoute',
    ],
    ['the same id twice', () => [open(() => ({})), open(() => ({}))], 'the id sample.open'],
    [
      'the same method and path',
      () =>
        ['one', 'two'].map((name) =>
          defineRoute({
            id: `sample.${name}`,
            method: 'GET',
            path: `/api/v1/things/:${name}`,
            access: { kind: 'session' },
            params: z.strictObject({ [name]: z.string() }),
            response: z.strictObject({}),
            handler: () => ({}),
          }),
        ),
      'answer GET',
    ],
  ])('%s', (_, routes, message) => {
    const { all } = ports();
    expect(() => buildServer({ routes: routes(), ports: all, config: CONFIG })).toThrow(message);
  });
});

describe('the request id', () => {
  it('is made by the server, whatever the client sends', async () => {
    const { app, calls } = server();
    const forged = newId();
    const headers = { 'x-request-id': forged, 'request-id': forged };
    await app.inject({ ...tenantRequest, headers });
    await app.inject({ ...tenantRequest, headers });
    const ids = calls.map(({ args }) => args['requestId']);
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain(forged);
    const missing = await app.inject({ url: '/nothing', headers });
    expect(expectError(missing, 404, 'NOT_FOUND').requestId).not.toBe(forged);
  });
});

describe('the tenant and the actor never come from the request', () => {
  const other = newId();

  it.each<[string, object]>([
    ['body', { payload: { name: 'n', tenantId: other } }],
    ['a nested body value', { payload: { name: 'n', tags: [{ tenantId: other }] } }],
    ['query', { url: `/api/v1/tenant/a1?tenantId=${other}` }],
    ['actor in the body', { payload: { name: 'n', userId: other } }],
  ])('is refused in the %s', async (_, change) => {
    const { app, calls } = server();
    const reply = await app.inject({ ...tenantRequest, ...change });
    expectError(reply, 400, 'VALIDATION_FAILED');
    expect(reply.body).not.toContain(other);
    expect(calls).toEqual([]);
  });

  it('is not passed on under a name of the prototype', async () => {
    const { app, calls } = server();
    const reply = await app.inject({
      ...tenantRequest,
      url: `/api/v1/tenant/a1?__proto__=${other}&limit=1`,
    });
    expect([200, 400]).toContain(reply.statusCode);
    expect(JSON.stringify(calls.map(({ args }) => args['input']))).not.toContain(other);
  });

  it('is ignored in a header', async () => {
    const { app, calls } = server();
    const headers = { 'x-tenant-id': other, tenantid: other, 'x-user-id': other };
    expect((await app.inject({ ...tenantRequest, headers })).statusCode).toBe(200);
    expect(JSON.stringify([calls[0]?.args['ctx'], calls[0]?.args['input']])).not.toContain(other);
  });
});

describe('what a client sends', () => {
  it.each<[string, object, string]>([
    ['an unknown body field', { payload: { name: 'n', extra: 'canary' } }, 'body'],
    ['a wrong body value', { payload: { name: 'canary-too-long' } }, 'body.name'],
    ['a wrong item', { payload: { name: 'n', tags: [1] } }, 'body.tags.0'],
    ['no body', { payload: undefined }, 'body'],
    ['an unknown query field', { url: '/api/v1/tenant/a1?canary=1' }, 'query'],
    ['a wrong query value', { url: '/api/v1/tenant/a1?limit=canary' }, 'query.limit'],
    [
      'two wrong places',
      { url: '/api/v1/tenant/a1?limit=101', payload: {} },
      'query.limit,body.name',
    ],
  ])('refuses %s, naming the field and no value', async (_, change, fields) => {
    const { app, calls } = server();
    const reply = await app.inject({ ...tenantRequest, ...change });
    expect(expectError(reply, 400, 'VALIDATION_FAILED').params).toEqual({ fields });
    expect(reply.body).not.toContain('canary');
    expect(calls).toEqual([]);
  });

  it.each([
    ['a query on a route without one', '/api/v1/session?a=1'],
    ['a body on a route without one', '/api/v1/open'],
  ])('refuses %s', async (_, url) => {
    const { app, calls } = server();
    if (url.includes('?')) {
      expectError(await app.inject({ url }), 400, 'VALIDATION_FAILED');
      expect(calls).toEqual([]);
      return;
    }
    let ran = 0;
    const route = defineRoute({
      id: 'sample.bare',
      method: 'POST',
      path: '/api/v1/open',
      access: { kind: 'public', reason: 'test' },
      response: z.strictObject({}),
      handler: () => {
        ran++;
        return {};
      },
    });
    const bare = serving(route).app;
    expectError(await bare.inject({ method: 'POST', url, payload: {} }), 400, 'VALIDATION_FAILED');
    expect((await bare.inject({ method: 'POST', url })).statusCode).toBe(200);
    expect(ran).toBe(1);
  });

  const nested = (depth: number) => `${'['.repeat(depth)}${']'.repeat(depth)}`;
  const json = { 'content-type': 'application/json' };
  const sent = async (payload: string, headers: Record<string, string> = json) => {
    const { app, calls } = server();
    const reply = await app.inject({ ...tenantRequest, payload, headers });
    return { reply, calls };
  };

  it.each<[string, string, Record<string, string>?]>([
    ['nested one too deep', `{"name":"n","tags":${nested(8)}}`],
    ['nested 20,000 deep', nested(20_000)],
    ['too large', JSON.stringify({ name: 'n', tags: ['x'.repeat(2_000)] })],
    ['no JSON', '{"name":'],
    ['empty', ''],
    ['a prototype', '{"name":"n","__proto__":{"admin":true}}'],
    ['a constructor', '{"name":"n","constructor":{"prototype":{}}}'],
    ['text', 'name', { 'content-type': 'text/plain' }],
    ['a form', 'name=n', { 'content-type': 'application/x-www-form-urlencoded' }],
  ])('refuses a body that is %s', async (_, payload, headers) => {
    const { reply, calls } = await sent(payload, headers);
    expectError(reply, 400, 'VALIDATION_FAILED');
    expect(calls).toEqual([]);
  });

  // A schema that would take any depth: only the limit can refuse.
  it.each([
    [8, 200, 1],
    [9, 400, 0],
    [20_000, 400, 0],
  ])('answers a body %i deep that the schema would take with %i', async (depth, status, ran) => {
    type Tree = Tree[];
    const Tree: z.ZodType<Tree> = z.lazy(() => z.array(Tree));
    let calls = 0;
    const route = defineRoute({
      id: 'sample.tree',
      method: 'POST',
      path: '/api/v1/tree',
      access: { kind: 'public', reason: 'test' },
      body: z.strictObject({ tree: Tree }),
      response: z.strictObject({}),
      handler: () => {
        calls++;
        return {};
      },
    });
    // The object is one level.
    const payload = `{"tree":${'['.repeat(depth - 1)}${']'.repeat(depth - 1)}}`;
    const { app } = serving(route, { bodyLimitBytes: 100_000 });
    const headers = { 'content-type': 'application/json' };
    const reply = await app.inject({ method: 'POST', url: '/api/v1/tree', payload, headers });
    expect(reply.statusCode).toBe(status);
    expect(calls).toBe(ran);
  });

  it('takes a body at the limits', async () => {
    // Seven arrays in an object are eight levels; brackets in a text are none.
    const { reply } = await sent(`{"name":"[[[[[[[[[["}`);
    expect(reply.statusCode).toBe(200);
    const deep = await sent(`{"name":"n","tags":${nested(7)}}`);
    // Deep enough for the parser, and then refused by the schema.
    expect(expectError(deep.reply, 400, 'VALIDATION_FAILED').params).toEqual({
      fields: 'body.tags.0',
    });
    const large = JSON.stringify({ name: 'n', tags: ['x'.repeat(1_970)] });
    expect(large.length).toBeLessThanOrEqual(2_000);
    expect((await sent(large)).reply.statusCode).toBe(200);
  });

  it.each(['/api/v1/%', `/api/v1/tenant/${'a'.repeat(200)}`])(
    'answers the URL %s in the same shape',
    async (url) => {
      const { app } = server();
      const reply = await app.inject({ method: 'POST', url });
      expect([400, 404]).toContain(reply.statusCode);
      ErrorBody.parse(reply.json());
    },
  );
});

describe('what leaves the server', () => {
  it('is what the response schema says', async () => {
    const value = { name: 'n', inner: { n: 1 }, list: [{ n: 2 }] };
    const { app } = serving(open(() => value));
    const reply = await app.inject({ url: '/api/v1/open' });
    expect(reply.json()).toEqual(value);
    expect(reply.headers['content-type']).toContain('application/json');
  });

  it.each<[string, unknown, string]>([
    ['an undeclared field', { name: 'n', secretField: 'canary' }, 'secretField'],
    ['a nested one', { name: 'n', inner: { n: 1, secretField: 'canary' } }, 'inner.secretField'],
    ['one in a list', { name: 'n', list: [{ n: 1, secretField: 'canary' }] }, 'list.0.secretField'],
    ['a name that is data', { name: 'n', 'canary@example.test': 1 }, '<key>'],
    ['a wrong type', { name: { canary: true } }, 'name'],
    ['nothing', undefined, ''],
  ])('is nothing of a response with %s', async (_, value, field) => {
    const { app, logs } = serving(open(() => value));
    const reply = await app.inject({ url: '/api/v1/open' });
    const error = expectError(reply, 500, 'INTERNAL');
    expect(Object.keys(error).sort()).toEqual(['code', 'requestId']);
    expect(reply.body).not.toMatch(/canary|secretField|"n"/);
    expect(logs).toEqual([
      expect.objectContaining({
        event: 'response-mismatch',
        route: 'sample.open',
        fields: [field],
      }),
    ]);
    expect(JSON.stringify(logs)).not.toContain('canary');
  });

  it('drops what is not a field: a toJSON and a prototype', async () => {
    class Row {
      name = 'n';
      toJSON() {
        return { name: 'n', hidden: 'canary' };
      }
    }
    const { app } = serving(open(() => new Row()));
    expect((await app.inject({ url: '/api/v1/open' })).body).toBe('{"name":"n"}');
  });

  it.each<[string, unknown]>([
    ['an error', new Error('canary-message')],
    ['an error with a status', Object.assign(new Error('canary'), { statusCode: 401 })],
    ['a driver error', Object.assign(new Error('canary'), { code: '23505', detail: 'canary' })],
    ['a gate error', new TenantTxRefusedError('canary')],
    ['a string', 'canary'],
    ['nothing', undefined],
  ])('is INTERNAL and the request id when the handler throws %s', async (_, thrown) => {
    const fail = () => {
      throw thrown;
    };
    const { app, logs } = serving(open(fail));
    const reply = await app.inject({ url: '/api/v1/open' });
    const error = expectError(reply, 500, 'INTERNAL');
    expect(Object.keys(error).sort()).toEqual(['code', 'requestId']);
    expect(reply.body).not.toContain('canary');
    expect(logs).toEqual([
      expect.objectContaining({ event: 'request-failed', requestId: error.requestId }),
    ]);
    expect(JSON.stringify(logs)).not.toContain('canary');
  });

  it.each<[ErrorCode, number]>([
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['VALIDATION_FAILED', 400],
    ['CONFLICT', 409],
    ['VERSION_CONFLICT', 409],
    ['IDEMPOTENCY_MISMATCH', 409],
    ['RATE_LIMITED', 429],
    ['UNAVAILABLE', 503],
    ['INTERNAL', 500],
  ])('maps %s to %i', async (code, status) => {
    const { app } = serving(
      open(() => {
        throw new AppError(code, { field: 'code' });
      }),
    );
    const reply = await app.inject({ url: '/api/v1/open' });
    const error = expectError(reply, status, code);
    expect(error.params).toEqual(code === 'INTERNAL' ? undefined : { field: 'code' });
    expect(reply.headers['retry-after']).toBe(code === 'UNAVAILABLE' ? '5' : undefined);
  });

  const limit = (code: string) => Object.assign(new Error('canary'), { code });
  it.each<[string, unknown, number]>([
    ['no connection', new DbCheckError('connection', 'canary'), 503],
    ['a failed role check', new DbCheckError('role', 'canary'), 500],
    ['a failed opener', new DbCheckError('opener', 'canary'), 500],
    ['a statement limit', new TenantTxAbortedError('canary', { cause: limit('57014') }), 503],
    ['an idle limit', new TenantTxAbortedError('canary', { cause: limit('25P03') }), 503],
    ['a transaction limit', new TenantTxAbortedError('canary', { cause: limit('25P04') }), 503],
    [
      'a hidden failed statement',
      new TenantTxAbortedError('canary', { cause: limit('23505') }),
      500,
    ],
    ['a lost connection', new TenantTxAbortedError('canary'), 500],
  ])('answers %s of the gate with its status', async (_, thrown, status) => {
    const { app } = serving(
      open(() => {
        throw thrown;
      }),
    );
    const reply = await app.inject({ url: '/api/v1/open' });
    expectError(reply, status, status === 503 ? 'UNAVAILABLE' : 'INTERNAL');
    expect(reply.body).not.toContain('canary');
    expect(reply.headers['retry-after']).toBe(status === 503 ? '5' : undefined);
  });
});

describe('time limits', () => {
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const SHORT = { transactionTimeoutMs: 100, requestMarginMs: 100 };

  it('a request outlives the longest transaction by the margin', () => {
    for (const transactionTimeoutMs of [1_000, 60_000, 600_000]) {
      const config = { ...CONFIG, transactionTimeoutMs };
      expect(requestTimeoutMs(config)).toBe(transactionTimeoutMs + REQUEST_MARGIN_MS);
      const { app } = serving(
        open(() => ({ name: 'n' })),
        config,
      );
      expect(app.server.requestTimeout).toBe(transactionTimeoutMs + REQUEST_MARGIN_MS);
      expect(app.server.timeout).toBeGreaterThan(app.server.requestTimeout);
    }
    // The wait for a connection of the gate, and time to answer.
    expect(REQUEST_MARGIN_MS).toBeGreaterThan(10_000);
  });

  it('answers a handler that takes too long as temporary', async () => {
    const route = open(() => later(2_000).then(() => ({ name: 'canary' })));
    const { app } = serving(route, SHORT);
    expectError(await app.inject({ url: '/api/v1/open' }), 503, 'UNAVAILABLE');
  });

  it('answers a handler within the limit', async () => {
    const route = open(() => later(50).then(() => ({ name: 'n' })));
    const { app } = serving(route, SHORT);
    expect((await app.inject({ url: '/api/v1/open' })).statusCode).toBe(200);
  });

  it('runs no handler when a port answers after the deadline', async () => {
    const slow = () => later(400).then(() => session);
    const { app, calls } = server({ sessions: { resolve: slow } }, SHORT);
    expectError(await app.inject(tenantRequest), 503, 'UNAVAILABLE');
    await later(400);
    expect(calls).toEqual([]);
  });
});

describe('on a socket', () => {
  const apps: ReturnType<typeof server>['app'][] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  const listening = async (app: ReturnType<typeof server>['app']): Promise<string> => {
    apps.push(app);
    return app.listen({ host: '127.0.0.1', port: 0 });
  };

  /** What the server sends to a client that writes this and then waits. */
  const raw = (address: string, text: string) =>
    new Promise<string>((resolve, reject) => {
      let received = '';
      const socket = connect(Number(new URL(address).port), '127.0.0.1', () => {
        socket.write(text);
      });
      socket.setEncoding('utf8');
      socket.on('data', (data) => (received += data as string));
      socket.on('error', reject);
      socket.on('close', () => {
        resolve(received);
      });
    });

  it('gives up on headers that do not end', async () => {
    const address = await listening(server({}, { headersTimeoutMs: 200 }).app);
    const answer = await raw(address, 'GET /api/v1/session HTTP/1.1\r\nHost: x\r\n');
    expect(answer).toMatch(/^HTTP\/1\.1 408 /);
  });

  it('gives up on a body that does not end', async () => {
    const config = { transactionTimeoutMs: 200, requestMarginMs: 100, headersTimeoutMs: 100 };
    const { app, calls } = server({}, config);
    const address = await listening(app);
    const head =
      'POST /api/v1/public HTTP/1.1\r\nHost: x\r\n' +
      'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{';
    await raw(address, head);
    expect(calls).toEqual([]);
  });

  it('runs a POST handler to its end within the limit, the body read', async () => {
    const route = defineRoute({
      id: 'sample.slow',
      method: 'POST',
      path: '/api/v1/slow',
      access: { kind: 'public', reason: 'test' },
      body: z.strictObject({}),
      response: z.strictObject({}),
      handler: () => new Promise<Record<string, never>>((resolve) => setTimeout(resolve, 200, {})),
    });
    const address = await listening(serving(route).app);
    const reply = await fetch(`${address}/api/v1/slow`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(reply.status).toBe(200);
  });

  it.each([
    [[], '127.0.0.1'],
    [['127.0.0.1'], '203.0.113.7'],
    [['192.0.2.1'], '127.0.0.1'],
  ])('with the trusted proxies %j sees the client %s', async (trustedProxies, expected) => {
    const route = defineRoute({
      id: 'sample.open',
      method: 'GET',
      path: '/api/v1/open',
      access: { kind: 'public', reason: 'test' },
      response: z.strictObject({}),
      handler: () => ({}),
    });
    const { app } = serving(route, { trustedProxies });
    let seen: string | undefined;
    app.addHook('onResponse', (request, _, done) => {
      seen = request.ip;
      done();
    });
    const address = await listening(app);
    await fetch(`${address}/api/v1/open`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    await expect.poll(() => seen).toBe(expected);
  });
});
