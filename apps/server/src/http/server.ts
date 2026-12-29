/**
 * The HTTP server, and the only file that touches Fastify. Routes come from `defineRoute` and from
 * nowhere else; every request runs origin, session, limits, tenant, policy, input, handler,
 * response, cookies, in that order. What `buildServer` returns cannot add a hook, an error handler
 * or a route: what a route needs, it gets through the route contract.
 */
import { recordDenied } from '@aibos/audit';
import { AppError, newId, RequestId, type TenantContext } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { POOL_WAIT_MS } from '@aibos/db/bootstrap';
import { AuthBusyError, clientKey, type Caller, type ResolvedSession } from '@aibos/identity';
import {
  isRouteDefinition,
  type InputLocation,
  type RouteDefinition,
  type RouteInput,
} from '@aibos/registry';
import Fastify, {
  type FastifyReply,
  type FastifyRequest,
  type InjectOptions,
  type LightMyRequestResponse,
} from 'fastify';
import { isIP, type AddressInfo, type Socket } from 'node:net';
import { recordCookies } from './cookies.ts';
import { failureOf, sendFailure, type Failure } from './errors.ts';
import { authorize, Denial, type Grant, type GuardPorts } from './guard.ts';
import { isDeeperThan, unstorableText } from './json.ts';
import { LimitExceeded, SessionLimiter, type SessionLimits } from './session-limit.ts';
import { ToldToWait } from './told-to-wait.ts';
import { errorFields, safely, stderrLog, type Log } from '../logging.ts';

export interface ServerPorts extends GuardPorts {
  /** Given to the handlers of tenant routes. */
  readonly db: Db;
  /** Writes the one event for the requests of a session that its limits refuse in a minute. */
  readonly limited: (session: ResolvedSession, caller: Caller) => Promise<void>;
  readonly log?: Log;
}

export interface HttpConfig extends SessionLimits {
  readonly bodyLimitBytes: number;
  readonly maxJsonDepth: number;
  /** For how long the request line and headers may take. */
  readonly headersTimeoutMs: number;
  /** For how long receiving a request, its body included, may take. */
  readonly requestTimeoutMs: number;
  /** For how long the session, tenant and policy ports may take together. */
  readonly portTimeoutMs: number;
  /** The transaction limit of the database gate, as given to `createDb`. */
  readonly transactionTimeoutMs: number;
  /** What a handler gets beyond that limit. */
  readonly handlerMarginMs: number;
  /** Addresses or networks of the proxies whose forwarding headers count. Empty: none. */
  readonly trustedProxies: readonly string[];
  /**
   * Where the pages that call us come from, as a browser's `Origin` says it. At least one: every
   * request but GET and HEAD must name one of them.
   */
  readonly allowedOrigins: readonly string[];
}

/**
 * For how long a handler may run, counted from when it is called: the longest transaction and a
 * margin above the wait for a connection.
 *
 * That makes a commit after the 503 unlikely, not impossible. The margin is certain to cover the
 * wait for a connection only: the role check, `BEGIN`, the opener and `COMMIT` take their time on
 * top, so with a slow enough database a transaction can still commit after the client was told
 * that the request failed. Such an answer invites no retry: the outcome is unknown.
 */
export const handlerTimeoutMs = (config: HttpConfig): number =>
  config.transactionTimeoutMs + config.handlerMarginMs;

/** The longest that one request can take, from its first byte to the end of its handler. */
const requestLimitMs = (config: HttpConfig): number =>
  config.requestTimeoutMs + config.portTimeoutMs + handlerTimeoutMs(config);

/** For how long `close` may take at most: a container's stop period must be longer. */
export const shutdownLimitMs = (config: HttpConfig): number => requestLimitMs(config) + 5_000;

export interface HttpServer {
  /** The port that it listens on. */
  listen(options: { host: string; port: number }): Promise<number>;
  close(): Promise<void>;
  /** A request without a socket. */
  inject(options: InjectOptions | string): Promise<LightMyRequestResponse>;
}

const MAX_REPORTED_FIELDS = 10;
const MAX_LOGGED_FIELDS = 5;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** They change nothing, whoever makes a browser send them. */
const SAFE_METHODS = new Set(['GET', 'HEAD']);

function assertConfig(config: HttpConfig): void {
  const { bodyLimitBytes, maxJsonDepth, headersTimeoutMs, requestTimeoutMs } = config;
  const { portTimeoutMs, transactionTimeoutMs, handlerMarginMs, allowedOrigins } = config;
  const { requestsPerMinute, denialsPerMinute } = config;
  const numbers = {
    ...{ bodyLimitBytes, maxJsonDepth, headersTimeoutMs, requestTimeoutMs },
    ...{ portTimeoutMs, transactionTimeoutMs, handlerMarginMs },
    ...{ requestsPerMinute, denialsPerMinute },
  };
  const wrong = Object.entries(numbers).flatMap(([name, value]) =>
    Number.isSafeInteger(value) && value > 0 ? [] : [name],
  );
  if (handlerMarginMs <= POOL_WAIT_MS) wrong.push('handlerMarginMs');
  // Node's timers take no more than this; a longer one would fire at once.
  if (!(shutdownLimitMs(config) < 2 ** 31)) wrong.push('the sum of the time limits');
  // Not a pattern and no path: what a browser sends is compared as it is.
  const isOrigin = (text: string) => URL.canParse(text) && new URL(text).origin === text;
  if (allowedOrigins.length === 0 || !allowedOrigins.every(isOrigin)) wrong.push('allowedOrigins');
  if (wrong.length > 0) {
    throw new Error(`Invalid HTTP config: ${[...new Set(wrong)].join(', ')}`);
  }
}

/**
 * Calls `work`, and gives up on it after `ms`. The work is not stopped: how it ends after that,
 * which nobody waits for any more, is told to `late`.
 */
async function within<T>(
  ms: number,
  work: () => T | Promise<T>,
  late: { readonly failed?: (error: unknown) => void; readonly done?: () => void } = {},
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let givenUp = false;
  const enough = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      givenUp = true;
      reject(new AppError('UNAVAILABLE'));
    }, ms);
  });
  const running = (async () => work())();
  running.then(
    () => {
      if (givenUp) late.done?.();
    },
    (error: unknown) => {
      if (givenUp) late.failed?.(error);
    },
  );
  try {
    return await Promise.race([running, enough]);
  } finally {
    clearTimeout(timer);
  }
}

/** Waits for `work`, which must not reject, for `ms` at most. */
async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const enough = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  try {
    await Promise.race([work, enough]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where the request comes from: the peer, or what the proxies we trust say of it. Of a socket that
 * is gone Node knows nothing.
 */
const addressOf = ({ ip }: { readonly ip?: string | undefined }): string => ip ?? '';

/** Paths of the schema, never a value or a name that the client made up. */
async function parsedInput(route: RouteDefinition, request: FastifyRequest): Promise<RouteInput> {
  const given: Record<InputLocation, unknown> = {
    params: request.params,
    query: request.query,
    body: request.body,
  };
  const input: Partial<Record<InputLocation, unknown>> = {};
  const wrong = new Set<string>();
  for (const location of ['params', 'query', 'body'] as const) {
    const schema = route[location];
    const value = given[location];
    if (!schema) {
      // Nothing is declared, so nothing may be sent. Parameters cannot exist without a schema.
      const sent =
        location === 'query'
          ? Object.keys(value ?? {}).length > 0
          : location === 'body' && value !== undefined;
      if (sent) wrong.add(location);
      continue;
    }
    const result = await schema.safeParseAsync(value);
    if (result.success) {
      input[location] = result.data;
      // Only now: every name in what was sent is one that the schema declares.
      const sent = unstorableText(value, [location]);
      for (const path of sent) wrong.add(path);
      // A transform can make such text from harmless text. Below the field, the names may be the
      // client's own, so the field is all that is named.
      if (sent.length === 0) {
        for (const path of unstorableText(result.data, [location])) {
          wrong.add(path.split('.').slice(0, 2).join('.'));
        }
      }
    } else {
      for (const { path } of result.error.issues) wrong.add([location, ...path].join('.'));
    }
  }
  if (wrong.size > 0) {
    const fields = [...wrong].slice(0, MAX_REPORTED_FIELDS).join(',');
    throw new AppError('VALIDATION_FAILED', { fields });
  }
  return input as RouteInput;
}

/** The first few paths of the schema; a name that the handler made up may itself be data. */
function mismatched(issues: readonly { code: string; path: PropertyKey[] }[]) {
  const fields = issues.map((issue) => {
    const path = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') path.push('<key>');
    return path.join('.').slice(0, 100);
  });
  const unique = [...new Set(fields)];
  return { fields: unique.slice(0, MAX_LOGGED_FIELDS), count: unique.length };
}

function assertRoutes(routes: readonly RouteDefinition[], policy: ServerPorts['policy']): void {
  // A wrapper that passes `authorize` on alone would drop the policy's refusal of a route.
  if (typeof (policy as Partial<ServerPorts['policy']>).assertServes !== 'function') {
    throw new Error('The policy has no assertServes');
  }
  const ids = new Set<string>();
  const places = new Set<string>();
  for (const route of routes) {
    if (!isRouteDefinition(route)) throw new Error('A route was not made by defineRoute');
    // Two names for a parameter are still one path.
    const place = `${route.method} ${route.path.replaceAll(/:[^/]+/g, ':')}`;
    if (ids.has(route.id)) throw new Error(`Two routes have the id ${route.id}`);
    if (places.has(place)) throw new Error(`Two routes answer ${route.method} ${route.path}`);
    ids.add(route.id);
    places.add(place);
    const { id, method, access } = route;
    if (access.kind === 'tenant') {
      policy.assertServes({ id, method, permission: access.permission });
    }
  }
}

/**
 * Node's answer to what it cannot read: no version, no path, nothing of the request. Says what it
 * answered, or nothing where there was nobody to answer.
 */
function clientError(
  error: NodeJS.ErrnoException,
  socket: Socket,
): { status: number; requestId?: string } | undefined {
  if (error.code === 'ECONNRESET' || !socket.writable) {
    socket.destroy();
    return undefined;
  }
  const requestId = newId();
  const [status, body] =
    error.code === 'ERR_HTTP_REQUEST_TIMEOUT'
      ? ['408 Request Timeout', JSON.stringify({ error: { code: 'VALIDATION_FAILED', requestId } })]
      : error.code === 'HPE_HEADER_OVERFLOW'
        ? [
            '431 Request Header Fields Too Large',
            '{"error":"Request Header Fields Too Large",' +
              '"message":"Exceeded maximum allowed HTTP header size","statusCode":431}',
          ]
        : ['400 Bad Request', '{"error":"Bad Request","message":"Client Error","statusCode":400}'];
  socket.write(
    `HTTP/1.1 ${status}\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\n` +
      `Content-Type: application/json\r\nConnection: close\r\n\r\n${body}`,
  );
  socket.destroy(error);
  const code = Number(status.slice(0, 3));
  return { status: code, ...(code === 408 && { requestId }) };
}

export function buildServer(options: {
  routes: readonly RouteDefinition[];
  ports: ServerPorts;
  config: HttpConfig;
}): HttpServer {
  const { ports, config } = options;
  // Read once: a list that answers differently the next time is checked as it is registered.
  const routes = [...options.routes];
  const log = safely(ports.log ?? stderrLog);
  assertConfig(config);
  assertRoutes(routes, ports.policy);
  const limiter = new SessionLimiter(config);
  const origins = new Set(config.allowedOrigins);

  /** Requests whose handler was called: of those, nobody knows that nothing was done. */
  const invoked = new WeakSet<FastifyRequest>();

  /** What the line of a request says beside its method and result. */
  const seen = new WeakMap<FastifyRequest, { route: string; ctx?: TenantContext }>();

  /** Requests that were answered with "later", and nothing else is wrong with. */
  const waiting = new WeakSet<FastifyRequest>();
  const toldToWait = new ToldToWait();
  const writeRest = (all = false): void => {
    for (const rest of toldToWait.over(all)) log({ event: 'told-to-wait', level: 'warn', ...rest });
  };

  const logRequest = (request: FastifyRequest, reply: FastifyReply): void => {
    const { route, ctx } = seen.get(request) ?? {};
    writeRest();
    const waits = waiting.has(request);
    if (waits) {
      const client = clientKey(addressOf(request));
      if (!toldToWait.isFirst(client, { requestId: request.id, route })) return;
    }
    const { actor } = ctx ?? {};
    const status = reply.statusCode;
    log({
      event: 'request',
      level: status >= 500 && !waits ? 'error' : status >= 400 ? 'warn' : 'info',
      requestId: request.id,
      route,
      method: request.method,
      status,
      durationMs: Math.round(reply.elapsedTime),
      tenantId: ctx?.tenantId,
      actorType: actor?.type,
      actorId:
        actor?.type === 'human'
          ? actor.userId
          : actor?.type === 'agent'
            ? actor.serviceIdentityId
            : actor?.name,
    });
  };

  /**
   * Writes the denial before it is answered, for what is left of the ports' time at most: a denial
   * that cannot be written in time, or at all, is answered as it would be.
   */
  const recordDenial = (denial: Denial, route: string, left: number): Promise<void> => {
    const { ctx, permission } = denial;
    const entry = { actionKey: route, actionVersion: 1, resourceType: 'route', reason: permission };
    const written = recordDenied(ports.db, ctx, entry, (error) => {
      const { requestId, tenantId } = ctx;
      const event = { event: 'audit-failed', level: 'error', route, requestId, tenantId };
      log({ ...event, ...errorFields(error) });
    });
    return atMost(left, written);
  };

  /** The same for the one event of a session that has asked too much. */
  const recordLimit = (
    { session }: LimitExceeded,
    caller: Caller,
    route: string,
    left: number,
  ): Promise<void> => {
    const { requestId } = caller;
    const written = (async () => ports.limited(session, caller))().catch((error: unknown) => {
      log({ event: 'audit-failed', level: 'error', route, requestId, ...errorFields(error) });
    });
    return atMost(left, written);
  };

  /** The answer to a failure. Nothing here may reach Fastify's own, which sends the message. */
  const respond = (
    request: FastifyRequest,
    reply: FastifyReply,
    error: unknown,
    route?: string,
  ): FastifyReply => {
    const requestId = request.id;
    try {
      const { code } = (error ?? {}) as { code?: unknown };
      // The client went away while it was sending: no failure of ours, and nobody to answer.
      const gone = !request.raw.complete && request.raw.destroyed && code === 'ECONNRESET';
      const failure: Failure = gone ? { code: 'VALIDATION_FAILED' } : failureOf(error);
      if (error instanceof AuthBusyError || error instanceof LimitExceeded) waiting.add(request);
      else if (failure.code === 'INTERNAL' || failure.code === 'UNAVAILABLE') {
        // The answer of a port or service that found no other: what matters is what it was.
        const told = error instanceof AppError && error.cause !== undefined ? error.cause : error;
        log({ event: 'request-failed', route, requestId, ...errorFields(told) });
      }
      return sendFailure(reply, requestId, failure, !invoked.has(request));
    } catch {
      const body = `{"error":{"code":"INTERNAL","requestId":"${requestId}"}}`;
      try {
        return reply.code(500).header('content-type', 'application/json').send(body);
      } catch {
        reply.hijack();
        reply.raw.statusCode = 500;
        reply.raw.setHeader('cache-control', 'no-store');
        reply.raw.end(body);
        return reply;
      }
    }
  };

  const app = Fastify({
    logger: false,
    // Ours alone: a client's id could forge or hide entries of the logs.
    genReqId: () => newId(),
    requestIdHeader: false,
    // A HEAD route of Fastify's making would be one that nobody declared.
    exposeHeadRoutes: false,
    // The one below is the only one there will ever be.
    allowErrorHandlerOverride: false,
    bodyLimit: config.bodyLimitBytes,
    requestTimeout: config.requestTimeoutMs,
    // An idle socket is closed only after any request on it would have been given up.
    connectionTimeout: requestLimitMs(config) + 5_000,
    http: {
      headersTimeout: config.headersTimeoutMs,
      // How often Node looks for late requests; its default is 30 seconds.
      connectionsCheckingInterval: Math.min(
        1_000,
        config.headersTimeoutMs,
        config.requestTimeoutMs,
      ),
    },
    trustProxy: config.trustedProxies.length > 0 ? [...config.trustedProxies] : false,
    // No hook of a request runs for these, so their line is written here.
    frameworkErrors: (error, request, reply) => {
      void respond(request, reply, error);
      logRequest(request, reply);
    },
    clientErrorHandler: (error, socket) => {
      const answered = clientError(error, socket);
      // There is no request: no route, and an id only where the answer carries one.
      if (answered) log({ event: 'request', level: 'warn', ...answered, ...errorFields(error) });
    },
  });

  // The route id, as the line of the request says it.
  app.setErrorHandler((error, request, reply) =>
    respond(request, reply, error, seen.get(request)?.route),
  );
  app.setNotFoundHandler((request, reply) => sendFailure(reply, request.id, { code: 'NOT_FOUND' }));
  // A handler for unknown paths under a prefix would be a route that declares nothing.
  app.setNotFoundHandler = () => {
    throw new Error('The not-found handler is fixed: declare routes with defineRoute');
  };

  app.addHook('onResponse', (request, reply, done) => {
    logRequest(request, reply);
    done();
  });

  // A method that no route can declare is as unknown as a path.
  app.addHook('onRequest', (request, _, done) => {
    done(METHODS.has(request.method) ? undefined : new AppError('NOT_FOUND'));
  });

  // Node keeps the connection of a request that was running when the server began to close, until
  // its idle limit: so the answer says that it is the last one.
  let closing = false;
  app.addHook('preClose', (done) => {
    closing = true;
    done();
  });
  app.addHook('onSend', (_, reply, payload, done) => {
    if (closing) void reply.header('connection', 'close');
    done(null, payload);
  });

  app.removeAllContentTypeParsers();
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const text = body as string;
    const refuse = () => {
      done(new AppError('VALIDATION_FAILED', { fields: 'body' }));
    };
    if (isDeeperThan(text, config.maxJsonDepth)) {
      refuse();
      return;
    }
    void parseJson(request, text, (error, value) => {
      if (error) refuse();
      else done(null, value);
    });
  });

  /** The route that is being registered right now: the only one Fastify may take. */
  let registering: RouteDefinition | undefined;
  app.addHook('onRoute', ({ method, url }) => {
    if (registering?.method !== method || registering.path !== url) {
      throw new Error(`Route not declared with defineRoute: ${String(method)} ${url}`);
    }
  });

  const granted = new WeakMap<FastifyRequest, Grant>();

  for (const route of routes) {
    registering = route;
    // Whatever it answers is about somebody's session, a refusal included.
    const uncached = route.access.kind !== 'public' || route.cookies.length > 0;
    app.route({
      method: route.method,
      url: route.path,
      // Before the body is read: who may not call learns nothing about what would be accepted.
      onRequest: async (request, reply) => {
        const requestId = RequestId.parse(request.id);
        seen.set(request, { route: route.id });
        if (uncached) void reply.header('cache-control', 'no-store');
        // Before the session is read, signing in included: a page of somebody else's can make a
        // browser send the cookie, but not this header with our origin.
        const { origin } = request.headers;
        if (!SAFE_METHODS.has(route.method) && (origin === undefined || !origins.has(origin))) {
          log({ event: 'origin-refused', level: 'warn', route: route.id, requestId });
          throw new AppError('FORBIDDEN');
        }
        const caller = { requestId, headers: Object.freeze({ ...request.headers }) };
        const asked = performance.now();
        const left = () => config.portTimeoutMs - (performance.now() - asked);
        let grant: Grant;
        try {
          grant = await within(config.portTimeoutMs, () =>
            authorize(route, caller, ports, limiter, log),
          );
        } catch (error) {
          if (error instanceof Denial) {
            seen.set(request, { route: route.id, ctx: error.ctx });
            await recordDenial(error, route.id, left());
          } else if (error instanceof LimitExceeded && error.first) {
            const from = { requestId, clientIp: addressOf(request) };
            await recordLimit(error, from, route.id, left());
          }
          throw error;
        }
        if (grant.kind === 'tenant') seen.set(request, { route: route.id, ctx: grant.ctx });
        granted.set(request, grant);
      },
      handler: async (request, reply) => {
        const grant = granted.get(request);
        if (!grant) throw new Error('A route ran without authorization');
        const input = await parsedInput(route, request);
        const requestId = RequestId.parse(request.id);
        const cookies = recordCookies();
        const declared = route.headers.flatMap((name) => {
          const value = request.headers[name];
          return typeof value === 'string' ? [[name, value] as const] : [];
        });
        const args = {
          input,
          requestId,
          ...(route.cookies.length > 0 && { cookies: cookies.recorder }),
          ...(route.headers.length > 0 && {
            headers: Object.freeze(Object.fromEntries(declared)),
          }),
          ...(route.clientAddress && { clientAddress: addressOf(request) }),
          ...(grant.kind === 'session' && { session: grant.session }),
          ...(grant.kind === 'tenant' && { ctx: grant.ctx, db: ports.db }),
        };
        invoked.add(request);
        const about = { route: route.id, requestId };
        /** For every end but the one that sends the cookies: nobody will have what they open. */
        const takeBack = () =>
          cookies.takeBack().catch((error: unknown) => {
            log({ event: 'take-back-failed', level: 'error', ...about, ...errorFields(error) });
          });
        const answer = async (): Promise<string | undefined> => {
          try {
            const response = await route.response.safeParseAsync(await route.handler(args));
            const text = response.success ? JSON.stringify(response.data) : undefined;
            if (text !== undefined) return text;
            const found = mismatched(response.error?.issues ?? [{ code: 'none', path: [] }]);
            log({ event: 'response-mismatch', ...about, ...found });
          } catch (error) {
            await takeBack();
            throw error;
          }
          await takeBack();
          return undefined;
        };
        // Its own time, whatever receiving the request and the ports have used.
        const body = await within(handlerTimeoutMs(config), answer, {
          // The client was told that nobody knows; here it is known, or known to be unknown.
          failed: (error) => {
            log({ event: 'handler-failed-late', level: 'error', ...about, ...errorFields(error) });
          },
          done: () => {
            void takeBack().then(() => {
              // A read that nobody waits for has done nothing else.
              if (SAFE_METHODS.has(route.method)) return;
              log({ event: 'handler-finished-late', level: 'warn', ...about });
            });
          },
        });
        if (body === undefined) return sendFailure(reply, requestId, { code: 'INTERNAL' });
        // Only here: no other answer sets or clears one, whatever the handler has noted.
        const noted = cookies.values();
        if (noted.length > 0) void reply.header('set-cookie', noted);
        return reply.type('application/json; charset=utf-8').send(body);
      },
    });
    registering = undefined;
  }

  const connections = new Set<Socket>();
  /** The requests of a connection that are not answered yet. */
  const pending = new WeakMap<Socket, Set<{ complete: boolean }>>();
  app.server.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  app.server.on('request', (request, response) => {
    const requests = pending.get(request.socket) ?? new Set();
    pending.set(request.socket, requests.add(request));
    response.once('close', () => requests.delete(request));
  });

  /**
   * Node stops watching its time limits once it closes. Whoever is idle or still sending after the
   * limit for receiving a request is cut off; a request that has arrived has its handler's time.
   */
  const close = async (): Promise<void> => {
    const sweep = setInterval(() => {
      for (const socket of connections) {
        const running = [...(pending.get(socket) ?? [])].some((request) => request.complete);
        if (!running) socket.destroy();
      }
    }, config.requestTimeoutMs);
    const last = setTimeout(() => {
      app.server.closeAllConnections();
    }, requestLimitMs(config));
    try {
      await app.close();
    } finally {
      clearInterval(sweep);
      clearTimeout(last);
      writeRest(true);
    }
  };

  let closed: Promise<void> | undefined;
  return Object.freeze<HttpServer>({
    listen: async ({ host, port }) => {
      // A name can stand for two addresses, and Fastify then opens a second server that the
      // shutdown does not see.
      if (isIP(host) === 0) throw new Error('The host to listen on is an IP address');
      await app.listen({ host, port });
      return (app.server.address() as AddressInfo).port;
    },
    close: () => (closed ??= close()),
    inject: async (request) => app.inject(request),
  });
}
