/** The guard, the bypasses and what leaves the server, with stub ports and no database. */
import { createInterimPolicy } from '@aibos/authz';
import { AppError, ErrorBody, newId, TenantContext, type ErrorCode } from '@aibos/contracts';
import {
  TenantTxAbortedError,
  TenantTxOutcomeUnknownError,
  TenantTxRefusedError,
  type Db,
} from '@aibos/db';
import { DbCheckError, POOL_WAIT_MS } from '@aibos/db/bootstrap';
import { defineRoute, type RouteDefinition } from '@aibos/registry';
import { connect } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LogEntry } from '../logging.ts';
import {
  buildServer,
  handlerTimeoutMs,
  shutdownLimitMs,
  type HttpConfig,
  type HttpServer,
  type ServerPorts,
} from './server.ts';

const ORIGIN = 'https://app.example.test';
const CONFIG: HttpConfig = {
  bodyLimitBytes: 2_000,
  maxJsonDepth: 8,
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 15_000,
  portTimeoutMs: 5_000,
  transactionTimeoutMs: 60_000,
  handlerMarginMs: 15_000,
  trustedProxies: [],
  allowedOrigins: [ORIGIN],
  requestsPerMinute: 100_000,
  denialsPerMinute: 100_000,
};

const userId = newId();
const session = { userId, sessionId: 'session-1', expiresAt: new Date(Date.now() + 60_000) };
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
  /** The one line of every answered request, apart from what else was written. */
  const requests: LogEntry[] = [];
  const all = {
    sessions: { resolve: () => Promise.resolve(session) },
    tenants: {
      resolve: ({ requestId }: { requestId: string }) => Promise.resolve(contextFor(requestId)),
    },
    policy: {
      assertServes: () => undefined,
      authorize: () => Promise.resolve({ allowed: true, reason: 'test' }),
    },
    db,
    limited: () => Promise.resolve(),
    log: (entry: LogEntry) => (entry.event === 'request' ? requests : logs).push(entry),
    ...change,
  } as ServerPorts;
  // A test that changes the policy changes its answer; it still serves every route.
  if (change.policy) {
    Object.assign(all, { policy: { assertServes: () => undefined, ...change.policy } });
  }
  return { all, logs, requests };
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

/** As a page of ours sends its requests, unless the test says otherwise. */
const fromPage = (app: HttpServer): HttpServer => ({
  ...app,
  inject: (request) =>
    app.inject(
      typeof request === 'string'
        ? request
        : { ...request, headers: { origin: ORIGIN, ...request.headers } },
    ),
});

function server(change: Parameters<typeof ports>[0] = {}, config: Partial<HttpConfig> = {}) {
  const { routes, calls } = sample();
  const { all, logs, requests } = ports(change);
  const app = fromPage(buildServer({ routes, ports: all, config: { ...CONFIG, ...config } }));
  return { app, calls, logs, requests };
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
  const app = fromPage(
    buildServer({ routes: [route], ports: all, config: { ...CONFIG, ...change } }),
  );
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
    [
      'a session without an end',
      { sessions: { resolve: answer({ userId, sessionId: 's' }) } },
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
  it('leaves no way to add one, or anything around the guard, to what is returned', () => {
    const app = buildServer({ routes: [], ports: ports().all, config: CONFIG });
    expect(Object.keys(app).sort()).toEqual(['close', 'inject', 'listen']);
    expect(Object.getPrototypeOf(app)).toBe(Object.prototype);
    expect(Object.isFrozen(app)).toBe(true);
    // @ts-expect-error no error handler that could send what an error says
    expect(app.setErrorHandler).toBeUndefined();
    // @ts-expect-error no hook that could answer before the guard
    expect(app.addHook).toBeUndefined();
    // @ts-expect-error no server underneath to listen on
    expect(app.server).toBeUndefined();
    // @ts-expect-error no way to add a route
    expect(app.get).toBeUndefined();
  });

  it('has no HEAD route beside a GET route', async () => {
    const { app, calls } = server();
    const reply = await app.inject({ method: 'HEAD', url: '/api/v1/session' });
    expect(reply.statusCode).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each<[string, () => RouteDefinition[], string]>([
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

  it('a list that answers differently when it is read again', async () => {
    const declared = open(() => ({ name: 'declared' }));
    const forged = { ...declared, path: '/api/v1/forged', id: 'sample.forged' };
    let reads = 0;
    const routes = {
      *[Symbol.iterator]() {
        yield reads++ === 0 ? declared : forged;
      },
    } as unknown as RouteDefinition[];
    const { all } = ports();
    const app = buildServer({ routes, ports: all, config: CONFIG });
    expect((await app.inject({ url: '/api/v1/forged' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/v1/open' })).statusCode).toBe(200);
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
    expectError(reply, 400, 'VALIDATION_FAILED');
    expect(reply.body).not.toContain(other);
    expect(calls).toEqual([]);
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

  it('refuses a query on a route without one', async () => {
    const { app, calls } = server();
    const reply = await app.inject({ url: '/api/v1/session?a=1' });
    expectError(reply, 400, 'VALIDATION_FAILED');
    expect(calls).toEqual([]);
  });

  it('refuses a body on a route without one', async () => {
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
    const { app } = serving(route);
    const url = '/api/v1/open';
    expectError(await app.inject({ method: 'POST', url, payload: {} }), 400, 'VALIDATION_FAILED');
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(200);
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
    ['an undeclared field', { name: 'n', secretField: 'canary' }, '<key>'],
    ['a nested one', { name: 'n', inner: { n: 1, secretField: 'canary' } }, 'inner.<key>'],
    ['one in a list', { name: 'n', list: [{ n: 1, secretField: 'canary' }] }, 'list.0.<key>'],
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
    expect(JSON.stringify(logs)).not.toMatch(/canary|secretField/);
  });

  it('logs a mismatch of thousands of fields in a few lines', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 6_000 }, (_, i) => [`key${String(i)}`, i]),
    );
    const list = Array.from({ length: 6_000 }, () => ({ n: 'canary' }));
    const { app, logs } = serving(open(() => ({ name: 'n', inner: { n: 1, ...many }, list })));
    expectError(await app.inject({ url: '/api/v1/open' }), 500, 'INTERNAL');
    expect(logs).toEqual([expect.objectContaining({ count: 6_001 })]);
    expect((logs[0]?.['fields'] as string[]).length).toBe(5);
    expect(JSON.stringify(logs).length).toBeLessThan(500);
    expect(JSON.stringify(logs)).not.toMatch(/key1|canary/);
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
      expect.objectContaining({
        ...{ event: 'request-failed', requestId: error.requestId },
        route: 'sample.open',
      }),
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
    // The handler has run: nobody knows that nothing was done.
    expect(reply.headers['retry-after']).toBeUndefined();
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
    // 503 would say that nothing was done.
    [
      'a COMMIT whose outcome nobody knows',
      new TenantTxOutcomeUnknownError('canary', { cause: limit('25P04') }),
      500,
    ],
  ])('answers %s of the gate with its status', async (_, thrown, status) => {
    const { app } = serving(
      open(() => {
        throw thrown;
      }),
    );
    const reply = await app.inject({ url: '/api/v1/open' });
    expectError(reply, status, status === 503 ? 'UNAVAILABLE' : 'INTERNAL');
    expect(reply.body).not.toContain('canary');
    expect(reply.headers['retry-after']).toBeUndefined();
  });
});

describe('time limits', () => {
  const after = <T>(ms: number, value: T) =>
    new Promise<T>((resolve) => setTimeout(resolve, ms, value));
  const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  afterEach(() => {
    vi.useRealTimers();
  });
  const HANDLER_MS = handlerTimeoutMs(CONFIG);

  it('gives a handler the transaction limit and a margin above the wait for a connection', () => {
    expect(HANDLER_MS).toBe(CONFIG.transactionTimeoutMs + CONFIG.handlerMarginMs);
    expect(CONFIG.handlerMarginMs).toBeGreaterThan(POOL_WAIT_MS);
  });

  it.each<[keyof HttpConfig, number]>([
    ['handlerMarginMs', 0],
    ['handlerMarginMs', -500],
    ['handlerMarginMs', Number.NaN],
    ['handlerMarginMs', Number.POSITIVE_INFINITY],
    ['handlerMarginMs', POOL_WAIT_MS],
    ['requestTimeoutMs', 0],
    ['portTimeoutMs', -1],
    ['portTimeoutMs', 1.5],
    ['transactionTimeoutMs', Number.NaN],
    ['transactionTimeoutMs', 2 ** 31],
    ['headersTimeoutMs', 0],
    ['bodyLimitBytes', Number.NaN],
  ])('does not start with %s = %d', (name, value) => {
    expect(() => server({}, { [name]: value })).toThrow(
      name === 'transactionTimeoutMs' ? 'HTTP' : name,
    );
  });

  it('starts with the smallest margin that is above the wait', () => {
    expect(() => server({}, { handlerMarginMs: POOL_WAIT_MS + 1 })).not.toThrow();
  });

  it('counts the time of a handler from when it is called, not from the request', async () => {
    fake();
    const slowPort = () => after(CONFIG.portTimeoutMs - 1, session);
    let done = false;
    const route = defineRoute({
      id: 'sample.open',
      method: 'GET',
      path: '/api/v1/open',
      access: { kind: 'session' },
      response: z.strictObject({ done: z.boolean() }),
      handler: () => after(HANDLER_MS - 1, { done: true }),
    });
    const { all } = ports({ sessions: { resolve: slowPort } });
    const app = buildServer({ routes: [route], ports: all, config: CONFIG });
    const reply = app.inject({ url: '/api/v1/open' }).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(CONFIG.portTimeoutMs + HANDLER_MS - 3);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect((await reply).statusCode).toBe(200);
  });

  it('answers a handler that takes too long as of unknown outcome: no retry', async () => {
    fake();
    const { app } = serving(open(() => after(HANDLER_MS * 2, { name: 'canary' })));
    const reply = app.inject({ url: '/api/v1/open' });
    await vi.advanceTimersByTimeAsync(HANDLER_MS);
    const late = await reply;
    expectError(late, 503, 'UNAVAILABLE');
    expect(late.headers['retry-after']).toBeUndefined();
  });

  it.each(['sessions', 'tenants', 'policy'] as const)(
    'gives up on the %s port with a retry, and runs no handler, also not later',
    async (port) => {
      fake();
      const answers = {
        sessions: session,
        tenants: null,
        policy: { allowed: true, reason: 'x' },
      };
      const slow = () => after(CONFIG.portTimeoutMs * 2, answers[port]);
      const method = port === 'policy' ? 'authorize' : 'resolve';
      const { app, calls } = server({ [port]: { [method]: slow } });
      const reply = app.inject(tenantRequest);
      await vi.advanceTimersByTimeAsync(CONFIG.portTimeoutMs);
      const late = await reply;
      expectError(late, 503, 'UNAVAILABLE');
      expect(late.headers['retry-after']).toBe('5');
      await vi.advanceTimersByTimeAsync(CONFIG.portTimeoutMs * 2);
      expect(calls).toEqual([]);
    },
  );

  it('gives the ports one limit together', async () => {
    fake();
    const most = CONFIG.portTimeoutMs * 0.6;
    const { app, calls } = server({
      sessions: { resolve: () => after(most, session) },
      policy: { authorize: () => after(most, { allowed: true, reason: 'x' }) },
    });
    const reply = app.inject(tenantRequest);
    await vi.advanceTimersByTimeAsync(CONFIG.portTimeoutMs * 2);
    expectError(await reply, 503, 'UNAVAILABLE');
    expect(calls).toEqual([]);
  });
});

/** An error path in which something else fails. */
describe('a failure inside the answer to a failure', () => {
  const throwing = () => {
    throw new Error('canary-log');
  };
  const rejecting = () => Promise.reject(new Error('canary-log'));
  const boom = () => {
    throw new Error('canary-handler');
  };

  it.each<[string, () => unknown]>([
    ['throws', throwing],
    ['rejects', rejecting],
  ])('of a log that %s does not fail the request', async (_, log) => {
    const failing = buildServer({
      routes: [open(boom)],
      ports: ports({ log }).all,
      config: CONFIG,
    });
    const mismatch = buildServer({
      routes: [open(() => ({ name: 'n', extra: 'canary-row' }))],
      ports: ports({ log }).all,
      config: CONFIG,
    });
    const port = server({ log, sessions: { resolve: boom } }).app;
    for (const [reply, status, code] of [
      [await failing.inject({ url: '/api/v1/open' }), 500, 'INTERNAL'],
      [await mismatch.inject({ url: '/api/v1/open' }), 500, 'INTERNAL'],
      [await port.inject(tenantRequest), 401, 'UNAUTHENTICATED'],
    ] as const) {
      expectError(reply, status, code);
      expect(reply.body).not.toContain('canary');
    }
  });

  it.each<[string, () => unknown]>([
    ['a code that nobody listed', () => new AppError('TEAPOT' as ErrorCode, { a: 'canary' })],
    ['a code of the prototype', () => new AppError('toString' as ErrorCode)],
    [
      'an error that cannot be read',
      () => ({
        get code(): string {
          throw new Error('canary-getter');
        },
      }),
    ],
  ])('of %s is a plain INTERNAL', async (_, make) => {
    const { app } = serving(
      open(() => {
        throw make();
      }),
    );
    const reply = await app.inject({ url: '/api/v1/open' });
    const error = expectError(reply, 500, 'INTERNAL');
    expect(Object.keys(error).sort()).toEqual(['code', 'requestId']);
    expect(reply.body).not.toMatch(/canary|FST_|statusCode/);
  });
});

describe('text that the database cannot take', () => {
  const other = '\\ud800';
  it.each<[string, object, string]>([
    ['a NUL in a body value', { payload: '{"name":"a\\u0000b"}' }, 'body.name'],
    ['a lone surrogate', { payload: `{"name":"${other}"}` }, 'body.name'],
    ['a NUL in a list', { payload: '{"name":"n","tags":["ok","\\u0000"]}' }, 'body.tags.1'],
    ['a NUL in a query', { url: '/api/v1/tenant/a1?limit=1%00' }, 'query.limit'],
    ['a NUL in the path', { url: '/api/v1/tenant/a%00' }, 'params.accountId'],
    ['a NUL in a name', { payload: '{"name":"n","a\\u0000":1}' }, 'body'],
  ])('refuses %s with the field and no value', async (_, change, fields) => {
    const { app, calls } = server();
    const headers = { 'content-type': 'application/json' };
    const reply = await app.inject({
      ...tenantRequest,
      headers,
      payload: '{"name":"n"}',
      ...change,
    });
    expect(expectError(reply, 400, 'VALIDATION_FAILED').params).toEqual({ fields });
    expect(calls).toEqual([]);
  });

  const transformed = (schema: z.ZodType) => {
    const seen: unknown[] = [];
    const route = defineRoute({
      id: 'sample.parse',
      method: 'POST',
      path: '/api/v1/parse',
      access: { kind: 'public', reason: 'test' },
      body: z.strictObject({ text: schema }),
      response: z.strictObject({}),
      handler: ({ input }) => {
        seen.push(input.body.text);
        return {};
      },
    });
    const { app } = serving(route, { bodyLimitBytes: 500_000 });
    const post = (text: string) =>
      app.inject({ method: 'POST', url: '/api/v1/parse', payload: { text } });
    return { post, seen };
  };
  const parsedJson = z.string().transform((text) => JSON.parse(text) as unknown);

  it.each<[string, z.ZodType, string, string]>([
    ['JSON.parse', parsedJson, '{"a":"\\u0000"}', '"clean"'],
    ['JSON.parse, in a name', parsedJson, '{"canary\\u0000":1}', '{"a":1}'],
    ['JSON.parse, far down', parsedJson, '{"canary":["\\ud800"]}', '{"canary":["x"]}'],
    ['decodeURIComponent', z.string().transform(decodeURIComponent), 'a%00b', 'a%20b'],
  ])('refuses what %s makes of harmless text', async (_, schema, bad, good) => {
    const { post, seen } = transformed(schema);
    const reply = await post(bad);
    expect(expectError(reply, 400, 'VALIDATION_FAILED').params).toEqual({ fields: 'body.text' });
    expect(reply.body).not.toContain('canary');
    expect(seen).toEqual([]);
    expect((await post(good)).statusCode).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it('looks through a result that is deeper than the stack', async () => {
    const { post } = transformed(parsedJson);
    const reply = await post(`${'['.repeat(100_000)}"\\u0000"${']'.repeat(100_000)}`);
    expectError(reply, 400, 'VALIDATION_FAILED');
  });

  it('takes other text as it is', async () => {
    const { app, calls } = server();
    const reply = await app.inject({ ...tenantRequest, payload: { name: 'İş \u{1F600}' } });
    expect(reply.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
  });
});

describe('a method that no route declares', () => {
  it.each(['QUERY', 'HEAD', 'OPTIONS', 'PROPFIND', 'TRACE'])(
    '%s is as unknown as a path, and no failure to log',
    async (method) => {
      const { app, calls, logs } = server();
      for (const url of ['/api/v1/session', '/nothing']) {
        const reply = await app.inject({ method: method as 'GET', url });
        expect(reply.statusCode).toBe(404);
      }
      expect(calls).toEqual([]);
      expect(logs).toEqual([]);
    },
  );
});

describe('the interim policy', () => {
  const route = (method: 'GET' | 'DELETE' | 'POST', permission: 'crm.account.read') =>
    defineRoute({
      id: 'crm.account.remove',
      method,
      path: '/api/v1/accounts',
      access: { kind: 'tenant', permission },
      response: z.strictObject({}),
      handler: () => ({}),
    });
  const build = (method: 'GET' | 'DELETE' | 'POST', listed: 'crm.account.read'[]) =>
    buildServer({
      routes: [route(method, 'crm.account.read')],
      ports: ports({ policy: createInterimPolicy({ memberPermissions: listed }) }).all,
      config: CONFIG,
    });

  it.each(['DELETE', 'POST'] as const)(
    'does not start with a %s route on a member permission',
    (method) => {
      expect(() => build(method, ['crm.account.read'])).toThrow('interim member permission');
    },
  );

  it('does not start with a wrapper that passes authorize on alone', () => {
    const inner = createInterimPolicy({ memberPermissions: ['crm.account.read'] });
    const wrapper = { authorize: inner.authorize.bind(inner) };
    const { all } = ports();
    const start = () =>
      buildServer({
        routes: [route('DELETE', 'crm.account.read')],
        // @ts-expect-error a policy without assertServes does not compile either
        ports: { ...all, policy: wrapper } satisfies ServerPorts,
        config: CONFIG,
      });
    expect(start).toThrow('no assertServes');
  });

  it('serves a GET route on a member permission, and a write route on one that nobody has', () => {
    expect(() => build('GET', ['crm.account.read'])).not.toThrow();
    expect(() => build('DELETE', [])).not.toThrow();
  });
});

describe('on a socket', () => {
  const apps: HttpServer[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  const listening = async (app: HttpServer): Promise<number> => {
    apps.push(app);
    return app.listen({ host: '127.0.0.1', port: 0 });
  };

  /** What the server sends to a client that writes this and then waits. */
  const raw = (port: number, text: string) =>
    new Promise<string>((resolve, reject) => {
      let received = '';
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(text);
      });
      socket.setEncoding('utf8');
      socket.on('data', (data) => (received += data as string));
      socket.on('error', reject);
      socket.on('close', () => {
        resolve(received);
      });
    });

  const head = (length: number) =>
    `POST /api/v1/public HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nConnection: close\r\n` +
    `Content-Type: application/json\r\nContent-Length: ${String(length)}\r\n\r\n`;

  it.each<[string, string]>([
    ['headers', 'GET /api/v1/session HTTP/1.1\r\nHost: x\r\n'],
    ['a body', `${head(100)}{`],
  ])('gives up on %s that do not end', async (_, text) => {
    const { app, calls, requests } = server({}, { headersTimeoutMs: 200, requestTimeoutMs: 300 });
    const answer = await raw(await listening(app), text);
    expect(answer).toMatch(/^HTTP\/1\.1 408 /);
    const body = ErrorBody.parse(JSON.parse(answer.slice(answer.indexOf('\r\n\r\n') + 4)));
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(calls).toEqual([]);
    expect(requests).toContainEqual(
      expect.objectContaining({ status: 408, requestId: body.error.requestId }),
    );
  });

  it.each<[string, string, number]>([
    ['what is no HTTP', 'canary /api/v1/secret\r\n\r\n', 400],
    ['headers too large', `GET /api/v1/canary HTTP/1.1\r\nX: ${'a'.repeat(40_000)}\r\n\r\n`, 431],
  ])('answers %s with no version, path or text of the request', async (_, text, status) => {
    const { app, requests } = server();
    const answer = await raw(await listening(app), text);
    expect(answer).toMatch(new RegExp(`^HTTP/1\\.1 ${String(status)} `));
    expect(answer).not.toMatch(/canary|fastify|node|api\/v1|\d+\.\d+\.\d+|server:/i);
    expect(requests).toMatchObject([{ event: 'request', level: 'warn', status }]);
    expect(JSON.stringify(requests)).not.toMatch(/canary|api\/v1|aaaa/);
  });

  it.each(['localhost', 'ip6-localhost', ''])('does not listen on the name %j', async (host) => {
    const { app } = server();
    await expect(app.listen({ host, port: 0 })).rejects.toThrow('IP address');
    await app.close();
  });

  it('runs the handler for a body that arrives slowly but within the limit', async () => {
    const { app, calls } = server({}, { requestTimeoutMs: 2_000 });
    const port = await listening(app);
    const answer = await new Promise<string>((resolve) => {
      let received = '';
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(head(2));
        setTimeout(() => socket.write('{}'), 300);
      });
      socket.on('data', (data) => (received += String(data)));
      socket.on('close', () => {
        resolve(received);
      });
    });
    expect(answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(calls).toHaveLength(1);
  });

  it('does not log a client that goes away while it sends', async () => {
    const { app, logs, calls } = server();
    const port = await listening(app);
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(`${head(100)}{`, () => setTimeout(() => socket.resetAndDestroy(), 5));
        });
        socket.on('close', () => {
          resolve();
        });
      });
    }
    await app.close();
    expect(logs).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('runs a POST handler to its end, the body read', async () => {
    const route = defineRoute({
      id: 'sample.slow',
      method: 'POST',
      path: '/api/v1/slow',
      access: { kind: 'public', reason: 'test' },
      body: z.strictObject({}),
      response: z.strictObject({}),
      handler: () => new Promise<Record<string, never>>((resolve) => setTimeout(resolve, 500, {})),
    });
    // Longer than the receive limit: the handler's time is its own.
    const port = await listening(serving(route, { requestTimeoutMs: 200 }).app);
    const reply = await fetch(`http://127.0.0.1:${String(port)}/api/v1/slow`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: '{}',
    });
    expect(reply.status).toBe(200);
  });

  it.each<[string, string]>([
    ['nothing', ''],
    ['its headers, byte by byte', 'GET /api/v1/session HTTP/1.1\r\nX: '],
    ['its body, byte by byte', `${head(1_000)}{`],
  ])('closes although a client goes on sending %s', async (_, start) => {
    const { app } = server({}, { headersTimeoutMs: 500, requestTimeoutMs: 500 });
    const port = await listening(app);
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    await new Promise((resolve) => socket.once('connect', resolve));
    if (start !== '') socket.write(start);
    const drip = setInterval(() => socket.write(' '), 50);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = performance.now();
    await app.close();
    clearInterval(drip);
    socket.destroy();
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('closes after the running requests, within the shutdown limit', async () => {
    const release = Promise.withResolvers<Record<string, never>>();
    const entered = Promise.withResolvers<undefined>();
    const route = open(() => {
      entered.resolve(undefined);
      return release.promise.then(() => ({ name: 'n' }));
    });
    const config = { ...CONFIG, requestTimeoutMs: 200 };
    const { app } = serving(route, config);
    const port = await listening(app);
    const running = fetch(`http://127.0.0.1:${String(port)}/api/v1/open`);
    await entered.promise;
    let closed = false;
    const closing = app.close().then(() => (closed = true));
    // Past several sweeps: a request that has arrived is not cut off.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(closed).toBe(false);
    release.resolve({});
    expect((await running).status).toBe(200);
    await closing;
    expect(shutdownLimitMs(config)).toBe(
      200 + config.portTimeoutMs + handlerTimeoutMs(config) + 5_000,
    );
  });
});

describe('the line of a request', () => {
  it.each<[string, string, number, string | undefined]>([
    ['a route', '/api/v1/session', 200, 'sample.session'],
    ['an unknown path', '/nothing?q=canary', 404, undefined],
    ['a path that the framework cannot read', '/api/v1/tenant/%zz', 400, undefined],
  ])('is written once for %s, without its path', async (_, url, status, route) => {
    const { app, requests } = server();
    const reply = await app.inject({ url });
    expect(reply.statusCode).toBe(status);
    await vi.waitFor(() => {
      expect(requests).toMatchObject([{ event: 'request', method: 'GET', status, route }]);
    });
    await new Promise((done) => setTimeout(done, 20));
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toMatch(/canary|nothing|%zz/);
  });
});
