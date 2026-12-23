/**
 * What the server does around the guard for every route alike: the origin of a request, the limits
 * of a session, its cookies, the cache, and a handler that fails too late. Stub ports, no database.
 */
import { AppError, ErrorBody, newId, TenantContext, UserId } from '@aibos/contracts';
import { TenantTxOutcomeUnknownError, type Db } from '@aibos/db';
import type { Caller, ResolvedSession } from '@aibos/identity';
import { defineRoute, type CookieRecorder, type RouteDefinition } from '@aibos/registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { LogEntry } from '../logging.ts';
import { buildServer, type HttpConfig, type ServerPorts } from './server.ts';

const ORIGIN = 'https://app.example.test';
const CONFIG: HttpConfig = {
  ...{ bodyLimitBytes: 2_000, maxJsonDepth: 8, headersTimeoutMs: 10_000 },
  ...{ requestTimeoutMs: 15_000, portTimeoutMs: 5_000, transactionTimeoutMs: 60_000 },
  ...{ handlerMarginMs: 15_000, trustedProxies: [], allowedOrigins: [ORIGIN] },
  ...{ requestsPerMinute: 5, denialsPerMinute: 2 },
};
const Ok = z.strictObject({ ok: z.boolean() });
const userId = UserId.parse(newId());
const sessionNamed = (sessionId: string): ResolvedSession => ({
  ...{ userId, sessionId, expiresAt: new Date(Date.now() + 60_000) },
});

function serving(
  routes: readonly RouteDefinition[],
  change: Partial<ServerPorts> = {},
  config: Partial<HttpConfig> = {},
) {
  const logs: LogEntry[] = [];
  const asked = { sessions: 0, tenants: 0, policy: 0 };
  const events: { session: ResolvedSession; caller: Caller }[] = [];
  const ports: ServerPorts = {
    sessions: {
      // The name of the session is the cookie: what a test wants to tell apart.
      resolve: ({ headers }) => {
        asked.sessions += 1;
        const { cookie } = headers;
        return Promise.resolve(typeof cookie === 'string' ? sessionNamed(cookie) : null);
      },
    },
    tenants: {
      resolve: ({ requestId }) => {
        asked.tenants += 1;
        const actor = { type: 'human', userId, membershipId: newId() };
        return Promise.resolve(TenantContext.parse({ tenantId: newId(), actor, requestId }));
      },
    },
    policy: {
      assertServes: () => undefined,
      authorize: () => {
        asked.policy += 1;
        return Promise.resolve({ allowed: true, reason: 'test' });
      },
    },
    db: {} as Db,
    limited: (session, caller) => {
      events.push({ session, caller });
      return Promise.resolve();
    },
    log: (entry) => logs.push(entry),
    ...change,
  };
  const app = buildServer({ routes, ports, config: { ...CONFIG, ...config } });
  return { app, logs, asked, events };
}

const spec = { response: Ok, handler: () => ({ ok: true }) };
const signIn = (handler: (args: { cookies: CookieRecorder }) => unknown) =>
  defineRoute({
    id: 'test.sign.in',
    method: 'POST',
    path: '/api/v1/sign-in',
    access: { kind: 'public', reason: 'test' },
    body: z.strictObject({}),
    cookies: ['session'],
    response: Ok,
    handler: handler as () => { ok: boolean },
  });
const signOut = defineRoute({
  ...spec,
  ...{ id: 'test.sign.out', method: 'DELETE', path: '/api/v1/sign-in' },
  ...{ access: { kind: 'session' }, cookies: ['session'] },
});
const own = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET') =>
  defineRoute({
    ...spec,
    ...{ id: 'test.own.read', method, path: '/api/v1/own', access: { kind: 'session' } },
  });
const things = defineRoute({
  ...spec,
  ...{ id: 'test.thing.read', method: 'GET', path: '/api/v1/things' },
  access: { kind: 'tenant', permission: 'test.thing.read' },
});
const open = defineRoute({
  ...spec,
  ...{ id: 'test.open', method: 'GET', path: '/api/v1/open' },
  access: { kind: 'public', reason: 'test' },
});
const page = { origin: ORIGIN };
const codeOf = (reply: { json: () => unknown }) => ErrorBody.parse(reply.json()).error.code;

afterEach(() => {
  vi.useRealTimers();
});

describe('the origin of a request', () => {
  const url = '/api/v1/own';
  const WRONG: [string, Record<string, string>][] = [
    ['none', {}],
    ['null', { origin: 'null' }],
    ['an empty one', { origin: '' }],
    ['another site', { origin: 'https://evil.example.test' }],
    ['the same host without TLS', { origin: 'http://app.example.test' }],
    ['another port', { origin: `${ORIGIN}:8443` }],
    ['one that only begins like ours', { origin: `${ORIGIN}.evil.example.test` }],
    ['ours with a path', { origin: `${ORIGIN}/` }],
    ['ours in capitals', { origin: ORIGIN.toUpperCase() }],
    ['two, one of them ours', { origin: `${ORIGIN}, https://evil.example.test` }],
    ['ours, but as the referrer', { referer: `${ORIGIN}/` }],
  ];

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'must be ours for %s, before the session is read',
    async (method) => {
      const { app, asked, logs } = serving([own(method)]);
      for (const [name, headers] of WRONG) {
        const reply = await app.inject({ method, url, headers: { cookie: 's', ...headers } });
        expect([reply.statusCode, codeOf(reply)], name).toEqual([403, 'FORBIDDEN']);
      }
      expect(asked.sessions).toBe(0);
      expect(logs.filter(({ event }) => event === 'origin-refused')).toHaveLength(WRONG.length);
      const reply = await app.inject({ method, url, headers: { cookie: 's', ...page } });
      expect(reply.statusCode).toBe(200);
      expect(asked.sessions).toBe(1);
    },
  );

  it('must be ours for a route that is open to all, too', async () => {
    let ran = 0;
    const { app } = serving([signIn(() => ({ ok: (ran += 1) > 0 }))]);
    const request = { method: 'POST', url: '/api/v1/sign-in', payload: {} } as const;
    for (const [, headers] of WRONG) {
      expect((await app.inject({ ...request, headers })).statusCode).toBe(403);
    }
    expect(ran).toBe(0);
    expect((await app.inject({ ...request, headers: page })).statusCode).toBe(200);
  });

  it('does not matter where nothing is changed, nor for a path that is not there', async () => {
    const { app } = serving([own()]);
    for (const [, headers] of WRONG) {
      const read = await app.inject({ url, headers: { cookie: 's', ...headers } });
      expect(read.statusCode).toBeOneOf([200, 429]);
      const nowhere = await app.inject({ method: 'POST', url: '/api/v1/nowhere', headers });
      expect([nowhere.statusCode, codeOf(nowhere)]).toEqual([404, 'NOT_FOUND']);
    }
  });

  it('never opens the answer to another site', async () => {
    const { app } = serving([own()]);
    const origin = 'https://evil.example.test';
    const read = await app.inject({ url, headers: { cookie: 's', origin } });
    const headers = { origin, 'access-control-request-method': 'POST' };
    const preflight = await app.inject({ method: 'OPTIONS', url, headers });
    expect([read.statusCode, preflight.statusCode]).toEqual([200, 404]);
    for (const reply of [read, preflight]) {
      expect(Object.keys(reply.headers).join()).not.toMatch(/access-control/i);
    }
  });

  it.each([
    ['nothing', []],
    ['a pattern', ['*']],
    ['null', ['null']],
    ['a path', [`${ORIGIN}/`]],
    ['a host', ['app.example.test']],
    ['a good one and an empty one', [ORIGIN, '']],
  ])('is configured, or the server does not start: %s', (_, allowedOrigins) => {
    expect(() => serving([own()], {}, { allowedOrigins })).toThrow('allowedOrigins');
  });
});

describe('the cookie of a session', () => {
  const COOKIE = '__Host-session=value.sig; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax';
  const GONE = '__Host-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax';
  const send = (route: RouteDefinition) =>
    serving([route]).app.inject({
      ...{ method: 'POST', url: '/api/v1/sign-in', payload: {}, headers: page },
    });

  it('is sent as the handler noted it, every one, in its order', async () => {
    const second = 'other=1; Path=/';
    const reply = await send(
      signIn(({ cookies }) => {
        cookies.set([COOKIE, second]);
        cookies.clear([GONE]);
        return { ok: true };
      }),
    );
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['set-cookie']).toEqual([COOKIE, second, GONE]);
  });

  it('is not there when nothing was noted', async () => {
    const reply = await send(signIn(() => ({ ok: true })));
    expect(reply.headers).not.toHaveProperty('set-cookie');
  });

  it.each<[string, (cookies: CookieRecorder) => unknown, number]>([
    ['an undeclared field', () => ({ ok: true, more: 1 }), 500],
    ['nothing', () => undefined, 500],
    ['an error', () => Promise.reject(new Error('x')), 500],
    ['a refusal', () => Promise.reject(new AppError('UNAUTHENTICATED')), 401],
    ['an outage', () => Promise.reject(new AppError('UNAVAILABLE')), 503],
  ])('is not sent with a handler that then gives %s', async (_, then, status) => {
    const route = signIn(({ cookies }) => {
      cookies.set([COOKIE]);
      return then(cookies);
    });
    const reply = await send(route);
    expect(reply.statusCode).toBe(status);
    expect(reply.headers).not.toHaveProperty('set-cookie');
    expect(reply.body).not.toContain('value.sig');
  });

  it.each<[string, (cookies: CookieRecorder) => void]>([
    [
      'a second header in it',
      (cookies) => {
        cookies.set([`${COOKIE}\r\nx: y`]);
      },
    ],
    [
      'no name',
      (cookies) => {
        cookies.set(['value']);
      },
    ],
    [
      'a letter that no header carries',
      (cookies) => {
        cookies.set(['session=ş']);
      },
    ],
    [
      'a living one to clear',
      (cookies) => {
        cookies.clear([COOKIE]);
      },
    ],
  ])('is refused with %s, and named nowhere', async (_, note) => {
    const route = signIn(({ cookies }) => {
      note(cookies);
      return { ok: true };
    });
    const { app, logs } = serving([route]);
    const reply = await app.inject({
      ...{ method: 'POST', url: '/api/v1/sign-in', payload: {}, headers: page },
    });
    expect(reply.statusCode).toBe(500);
    expect(reply.headers).not.toHaveProperty('set-cookie');
    expect(JSON.stringify(logs)).not.toContain('value.sig');
  });
});

describe('what a handler learns of a request', () => {
  const learning = (change: object) => {
    const seen: Record<string, unknown>[] = [];
    const route = defineRoute({
      ...{ id: 'test.learn', method: 'GET', path: '/api/v1/learn', response: Ok },
      ...{ access: { kind: 'session' }, ...change },
      handler: (args: object) => {
        seen.push(args as Record<string, unknown>);
        return { ok: true };
      },
    });
    return { route, seen };
  };
  const headers = {
    ...{ cookie: 's', 'if-match': '"1"', referer: 'x', 'x-forwarded-for': '203.0.113.9' },
  };

  it('is nothing beside its input that its route has not declared', async () => {
    const { route, seen } = learning({});
    await serving([route]).app.inject({ url: '/api/v1/learn', headers });
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(['input', 'requestId', 'session']);
  });

  it('is the headers it declared, and of these the ones that were sent', async () => {
    const { route, seen } = learning({ headers: ['if-match', 'if-none-match'] });
    await serving([route]).app.inject({ url: '/api/v1/learn', headers });
    expect(seen[0]?.['headers']).toEqual({ 'if-match': '"1"' });
  });

  it.each([
    ['of the peer, whatever a header says', [], '127.0.0.1'],
    ['behind a proxy we trust', ['127.0.0.1'], '203.0.113.9'],
    ['of the peer that is no such proxy', ['10.0.0.1'], '127.0.0.1'],
  ])('is the address %s', async (_, trustedProxies, address) => {
    const { route, seen } = learning({ clientAddress: true });
    const { app } = serving([route], {}, { trustedProxies });
    await app.inject({ url: '/api/v1/learn', headers });
    expect(seen[0]?.['clientAddress']).toBe(address);
  });
});

describe('Cache-Control', () => {
  it('forbids to keep any answer about a session, and says nothing of the others', async () => {
    const routes = [own(), things, signOut, signIn(() => ({ ok: true })), open];
    const refusing = {
      assertServes: () => undefined,
      authorize: () => Promise.reject(new Error()),
    };
    const { app } = serving(routes, { policy: refusing });
    const status = async (request: object) => {
      const reply = await app.inject(request);
      return [reply.statusCode, reply.headers['cache-control']];
    };
    const cookie = 's';
    const post = { method: 'POST', url: '/api/v1/sign-in' };
    expect(await status({ url: '/api/v1/own', headers: { cookie } })).toEqual([200, 'no-store']);
    expect(await status({ url: '/api/v1/own' })).toEqual([401, 'no-store']);
    expect(await status({ url: '/api/v1/things', headers: { cookie } })).toEqual([403, 'no-store']);
    expect(await status({ ...post, payload: {}, headers: page })).toEqual([200, 'no-store']);
    expect(await status({ ...post, payload: { a: 1 }, headers: page })).toEqual([400, 'no-store']);
    expect(await status({ ...post, payload: {} })).toEqual([403, 'no-store']);
    expect(await status({ url: '/api/v1/open' })).toEqual([200, undefined]);
  });
});

describe('the limits of a session', () => {
  const ask = async (app: ReturnType<typeof serving>['app'], url: string, cookie = 's') => {
    const reply = await app.inject({ url, headers: { cookie } });
    return { status: reply.statusCode, reply };
  };
  const denying = {
    policy: {
      assertServes: () => undefined,
      authorize: () => Promise.resolve({ allowed: false, reason: 'test' }),
    },
  };

  it('refuses more requests than a minute has, in front of the tenant step', async () => {
    const { app, asked, events } = serving([things, own()]);
    for (let i = 0; i < 5; i++) {
      expect((await ask(app, i % 2 ? '/api/v1/things' : '/api/v1/own')).status).toBe(200);
    }
    const before = { ...asked };
    const over = await Promise.all(Array.from({ length: 20 }, () => ask(app, '/api/v1/things')));
    for (const { status, reply } of over) {
      expect([status, codeOf(reply)]).toEqual([429, 'RATE_LIMITED']);
      expect(Object.keys(reply.json<{ error: object }>().error).sort()).toEqual([
        ...['code', 'requestId'],
      ]);
      expect(Number(reply.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(Number(reply.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(reply.headers['cache-control']).toBe('no-store');
    }
    // Nothing was looked up for a tenant, and one event stands for the twenty.
    expect([asked.tenants, asked.policy]).toEqual([before.tenants, before.policy]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      ...{ session: { userId, sessionId: 's' }, caller: { clientIp: '127.0.0.1' } },
    });
  });

  it('counts each session for itself, and again from nothing after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { app, events } = serving([own()]);
    for (let i = 0; i < 6; i++) await ask(app, '/api/v1/own');
    expect((await ask(app, '/api/v1/own')).status).toBe(429);
    expect((await ask(app, '/api/v1/own', 'other')).status).toBe(200);
    vi.setSystemTime(Date.now() + 60_001);
    expect((await ask(app, '/api/v1/own')).status).toBe(200);
    for (let i = 0; i < 6; i++) await ask(app, '/api/v1/own');
    expect(events).toHaveLength(2);
  });

  it('does not keep anybody from signing out', async () => {
    const { app } = serving([own(), signOut]);
    for (let i = 0; i < 6; i++) await ask(app, '/api/v1/own');
    const headers = { cookie: 's', ...page };
    const out = await app.inject({ method: 'DELETE', url: '/api/v1/sign-in', headers });
    expect(out.statusCode).toBe(200);
  });

  /** Counts what would be a transaction and a row for each refusal. */
  const counting = () => {
    let written = 0;
    const withTenantTx = () => ((written += 1), Promise.reject(new Error('counted')));
    return { db: { withTenantTx } as unknown as Db, written: () => written };
  };

  it('writes no more refusals than a minute has, however many come at once', async () => {
    const { db, written } = counting();
    const { app, events } = serving([things], { ...denying, db }, { requestsPerMinute: 1_000 });
    const all = await Promise.all(Array.from({ length: 50 }, () => ask(app, '/api/v1/things')));
    const count = (wanted: number) => all.filter(({ status }) => status === wanted).length;
    expect([count(403), count(429), written()]).toEqual([2, 48, 2]);
    expect(events).toHaveLength(1);
  });

  it('refuses the session at the tenant step after that, and its other routes not', async () => {
    const { db } = counting();
    const { app, asked } = serving(
      ...([[things, own()], { ...denying, db }, { requestsPerMinute: 1_000 }] as const),
    );
    for (let i = 0; i < 2; i++) expect((await ask(app, '/api/v1/things')).status).toBe(403);
    const { tenants } = asked;
    expect((await ask(app, '/api/v1/things')).status).toBe(429);
    expect(asked.tenants).toBe(tenants);
    expect((await ask(app, '/api/v1/own')).status).toBe(200);
    expect((await ask(app, '/api/v1/things', 'other')).status).toBe(403);
  });

  it('writes one event for both limits together', async () => {
    const { db } = counting();
    const { app, events } = serving([things], { ...denying, db });
    for (let i = 0; i < 12; i++) await ask(app, '/api/v1/things');
    expect(events).toHaveLength(1);
  });

  it('answers the same when the event cannot be written, or not in time', async () => {
    const limited = () => Promise.reject(new Error('canary'));
    const { app, logs } = serving([own()], { limited });
    for (let i = 0; i < 5; i++) await ask(app, '/api/v1/own');
    const { status, reply } = await ask(app, '/api/v1/own');
    expect([status, reply.body.includes('canary')]).toEqual([429, false]);
    expect(logs.filter(({ event }) => event === 'audit-failed')).toHaveLength(1);

    const never = () => new Promise<void>(() => undefined);
    const stuck = serving([own()], { limited: never }, { portTimeoutMs: 200 });
    for (let i = 0; i < 5; i++) await ask(stuck.app, '/api/v1/own');
    expect((await ask(stuck.app, '/api/v1/own')).status).toBe(429);
  });

  it.each(['requestsPerMinute', 'denialsPerMinute'] as const)(
    'is a number, or the server does not start: %s',
    (name) => {
      for (const wrong of [0, -1, 1.5, Number.NaN, Infinity]) {
        expect(() => serving([own()], {}, { [name]: wrong })).toThrow(name);
      }
    },
  );
});

describe('a port that says that the database did not answer', () => {
  it.each(['sessions', 'tenants'] as const)('is no refusal: %s', async (port) => {
    const cause = Object.assign(new Error('canary'), { code: '08006', severity: 'FATAL' });
    const failure = Object.assign(new AppError('UNAVAILABLE'), { cause });
    const { app, logs } = serving([things], { [port]: { resolve: () => Promise.reject(failure) } });
    const reply = await app.inject({ url: '/api/v1/things', headers: { cookie: 's' } });
    expect([reply.statusCode, codeOf(reply)]).toEqual([503, 'UNAVAILABLE']);
    expect(reply.headers).not.toHaveProperty('set-cookie');
    // The log says what it was, not only that there was something.
    expect(logs).toContainEqual(
      expect.objectContaining({ event: 'request-failed', sqlstate: '08006' }),
    );
  });
});

describe('a handler that fails after its time', () => {
  it('leaves one line with the id of the request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const release = Promise.withResolvers<{ ok: boolean }>();
    const entered = Promise.withResolvers<undefined>();
    const route = defineRoute({
      ...{ id: 'test.slow', method: 'GET', path: '/api/v1/slow', response: Ok },
      access: { kind: 'public', reason: 'test' },
      handler: () => {
        entered.resolve(undefined);
        return release.promise;
      },
    });
    const { app, logs } = serving([route]);
    const asked = app.inject({ url: '/api/v1/slow' });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(75_000);
    const reply = await asked;
    expect(reply.statusCode).toBe(503);
    const { requestId } = ErrorBody.parse(reply.json()).error;
    const late = () => logs.filter(({ event }) => event === 'handler-failed-late');
    expect(late()).toEqual([]);
    release.reject(new TenantTxOutcomeUnknownError('canary'));
    await vi.advanceTimersByTimeAsync(0);
    expect(late()).toEqual([
      expect.objectContaining({
        ...{ level: 'error', route: 'test.slow', requestId },
        error: 'TenantTxOutcomeUnknownError',
      }),
    ]);
  });

  it('leaves none of its own where it fails in time', async () => {
    const route = signIn(() => Promise.reject(new Error('x')));
    const { app, logs } = serving([route]);
    await app.inject({ method: 'POST', url: '/api/v1/sign-in', payload: {}, headers: page });
    expect(logs.map(({ event }) => event).sort()).toEqual(['request', 'request-failed']);
  });
});
