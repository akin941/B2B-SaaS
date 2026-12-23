/**
 * The HTTP server. Routes come from `defineRoute` and from nowhere else; every request runs
 * session, tenant, policy, input, handler, response, in that order.
 */
import { AppError, newId, RequestId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import {
  isRouteDefinition,
  type InputLocation,
  type RouteDefinition,
  type RouteInput,
} from '@aibos/registry';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { failureOf, sendFailure } from './errors.ts';
import { authorize, type Grant, type GuardPorts } from './guard.ts';
import { isDeeperThan } from './json.ts';
import { errorFields, stderrLog, type Log } from './log.ts';

export interface ServerPorts extends GuardPorts {
  /** Given to the handlers of tenant routes. */
  readonly db: Db;
  readonly log?: Log;
}

export interface HttpConfig {
  readonly bodyLimitBytes: number;
  readonly maxJsonDepth: number;
  /** For how long the request line and headers may take. */
  readonly headersTimeoutMs: number;
  /** The transaction limit of the database gate: the request limit is derived from it. */
  readonly transactionTimeoutMs: number;
  /** Addresses or networks of the proxies whose forwarding headers count. Empty: none. */
  readonly trustedProxies: readonly string[];
  readonly requestMarginMs?: number;
}

/**
 * By how much a request outlives the longest transaction: 10 seconds, for which the gate waits for
 * a connection, and 5 for the rest. So the database ends the transaction before the server gives
 * up on the request, and nothing goes on after the client was told that it failed.
 */
export const REQUEST_MARGIN_MS = 15_000;

export const requestTimeoutMs = (config: HttpConfig): number =>
  config.transactionTimeoutMs + (config.requestMarginMs ?? REQUEST_MARGIN_MS);

const MAX_REPORTED_FIELDS = 10;

/** Rejects with `UNAVAILABLE` at the deadline. The work is not stopped: its transaction is. */
async function within<T>(deadline: number, work: () => T | Promise<T>): Promise<T> {
  const left = deadline - performance.now();
  if (left <= 0) throw new AppError('UNAVAILABLE');
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AppError('UNAVAILABLE'));
    }, left);
  });
  try {
    return await Promise.race([work(), late]);
  } finally {
    clearTimeout(timer);
  }
}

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
    if (result.success) input[location] = result.data;
    else for (const { path } of result.error.issues) wrong.add([location, ...path].join('.'));
  }
  if (wrong.size > 0) {
    const fields = [...wrong].slice(0, MAX_REPORTED_FIELDS).join(',');
    throw new AppError('VALIDATION_FAILED', { fields });
  }
  return input as RouteInput;
}

function assertRoutes(routes: readonly RouteDefinition[]): void {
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
  }
}

export function buildServer(options: {
  routes: readonly RouteDefinition[];
  ports: ServerPorts;
  config: HttpConfig;
}): FastifyInstance {
  const { routes, ports, config } = options;
  const log = ports.log ?? stderrLog;
  assertRoutes(routes);
  const timeout = requestTimeoutMs(config);

  const fail = (request: FastifyRequest, error: unknown, route?: string) => {
    const failure = failureOf(error);
    if (failure.code === 'INTERNAL' || failure.code === 'UNAVAILABLE') {
      const requestId = request.id;
      log({ event: 'request-failed', route, requestId, ...errorFields(error) });
    }
    return failure;
  };

  const app = Fastify({
    logger: false,
    // Ours alone: a client's id could forge or hide entries of the logs.
    genReqId: () => newId(),
    requestIdHeader: false,
    // A HEAD route of Fastify's making would be one that nobody declared.
    exposeHeadRoutes: false,
    bodyLimit: config.bodyLimitBytes,
    requestTimeout: timeout,
    // An idle socket is closed only after a request on it would have been given up.
    connectionTimeout: timeout + 5_000,
    http: {
      headersTimeout: config.headersTimeoutMs,
      // How often Node looks for late requests; its default is 30 seconds.
      connectionsCheckingInterval: Math.min(1_000, config.headersTimeoutMs),
    },
    trustProxy: config.trustedProxies.length > 0 ? [...config.trustedProxies] : false,
    frameworkErrors: (error, request, reply) => {
      void sendFailure(reply, request.id, fail(request, error));
    },
  });

  app.setErrorHandler((error, request, reply) =>
    sendFailure(reply, request.id, fail(request, error, request.routeOptions.url)),
  );
  app.setNotFoundHandler((request, reply) => sendFailure(reply, request.id, { code: 'NOT_FOUND' }));
  // A handler for unknown paths under a prefix would be a route that declares nothing.
  app.setNotFoundHandler = () => {
    throw new Error('The not-found handler is fixed: declare routes with defineRoute');
  };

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

  const granted = new WeakMap<FastifyRequest, { grant: Grant; deadline: number }>();

  for (const route of routes) {
    registering = route;
    app.route({
      method: route.method,
      url: route.path,
      // Before the body is read: who may not call learns nothing about what would be accepted.
      onRequest: async (request) => {
        const deadline = performance.now() + timeout;
        const caller = {
          requestId: RequestId.parse(request.id),
          headers: Object.freeze({ ...request.headers }),
        };
        const grant = await within(deadline, () => authorize(route, caller, ports, log));
        granted.set(request, { grant, deadline });
      },
      handler: async (request, reply) => {
        const authorized = granted.get(request);
        if (!authorized) throw new Error('A route ran without authorization');
        const { grant, deadline } = authorized;
        const input = await parsedInput(route, request);
        const requestId = RequestId.parse(request.id);
        const args = {
          input,
          requestId,
          ...(grant.kind === 'session' && { session: grant.session }),
          ...(grant.kind === 'tenant' && { ctx: grant.ctx, db: ports.db }),
        };
        const result = await within(deadline, () => route.handler(args));
        const response = await route.response.safeParseAsync(result);
        const body = response.success ? JSON.stringify(response.data) : undefined;
        if (body === undefined) {
          const fields = (response.error?.issues ?? []).flatMap((issue) => {
            const path = issue.path.join('.');
            if (issue.code !== 'unrecognized_keys') return [path];
            // A name that is no identifier may itself be data.
            return issue.keys.map((key) => {
              const name = /^[A-Za-z_]\w{0,63}$/.test(key) ? key : '<key>';
              return path === '' ? name : `${path}.${name}`;
            });
          });
          log({ event: 'response-mismatch', route: route.id, requestId, fields });
          return sendFailure(reply, requestId, { code: 'INTERNAL' });
        }
        return reply.type('application/json; charset=utf-8').send(body);
      },
    });
    registering = undefined;
  }
  return app;
}
