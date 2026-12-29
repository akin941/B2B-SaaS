/** `api` mode: the database checks, then the server; on the way out, the other way round. */
import {
  assertCatalogued,
  assertDeployed,
  catalogueOf,
  createInterimPolicy,
  type ModuleDeclaration,
  type Stored,
} from '@aibos/authz';
import { loadConfig } from '@aibos/config';
import type { Db } from '@aibos/db';
import { createAuthDb, createDb, readStoredCatalogue, type AuthDb } from '@aibos/db/bootstrap';
import {
  authSettings,
  createSessionResolver,
  createSessions,
  createTenantContextResolver,
  type AuthPort,
  type Sessions,
} from '@aibos/identity';
import { createBetterAuthPort } from '@aibos/identity/better-auth';
import type { RouteDefinition } from '@aibos/registry';
import { CATALOGUE, DECLARATIONS, OPERATIONS } from './catalogue.ts';
import { ApiEnv } from './config.ts';
import type { GuardPorts } from './http/guard.ts';
import { errorFields, safely, stderrLog, type Log } from './logging.ts';
import {
  buildServer,
  handlerTimeoutMs,
  shutdownLimitMs,
  type HttpConfig,
  type ServerPorts,
} from './http/server.ts';
import {
  collectRoutes,
  INTERIM_MEMBER_PERMISSIONS,
  routePackages,
  type RouteDependencies,
} from './routes.ts';

/** Who is calling and for which tenant, from the database; and what the session routes do. */
export function sessionParts(given: {
  readonly db: Db;
  readonly authDb: AuthDb;
  readonly auth: AuthPort;
  readonly log: Log;
}): {
  readonly sessions: Sessions;
  readonly ports: Pick<ServerPorts, 'sessions' | 'tenants' | 'limited'>;
} {
  const { db, authDb, auth } = given;
  const log = safely(given.log);
  const sessions = createSessions({
    ...{ auth, authDb },
    failed: (what, error, requestId) => {
      log({ event: `${what}-failed`, level: 'error', requestId, ...errorFields(error) });
    },
  });
  return {
    sessions,
    ports: {
      sessions: createSessionResolver({ auth, authDb }),
      tenants: createTenantContextResolver({ db, authDb }),
      limited: (session, caller) => sessions.limited(session, caller),
    },
  };
}

export interface Api {
  readonly port: number;
  /** The routes that were handed to the server: what it mounts, and nothing else. */
  readonly routes: readonly RouteDefinition[];
  /** What a handler has, from the same transaction limit that the gate was given. */
  readonly handlerTimeoutMs: number;
  /** For how long `close` may take at most. */
  readonly closeLimitMs: number;
  /** Takes no new request, finishes the running ones, then closes the pools. */
  close(): Promise<void>;
}

export interface ApiOptions {
  /** Where the server writes; standard error unless a test says otherwise. */
  readonly log?: Log;
  readonly routes?: (dependencies: RouteDependencies) => readonly RouteDefinition[];
  /** In place of the ones that ask the database; for tests. */
  readonly ports?: (db: Db) => Partial<Pick<GuardPorts, 'sessions' | 'tenants' | 'policy'>>;
  /**
   * Of the routes that a test brings: they are held to these beside the catalogue. The database is
   * not asked for them.
   */
  readonly testPermissions?: readonly ModuleDeclaration[];
}

/** Every permission that a route, a command, a query or the interim policy names is declared. */
export function assertServedPermissions(
  routes: readonly RouteDefinition[],
  testPermissions: readonly ModuleDeclaration[] = [],
): void {
  const catalogue =
    testPermissions.length === 0 ? CATALOGUE : catalogueOf([...DECLARATIONS, ...testPermissions]);
  assertCatalogued(catalogue, {
    routes: routes.flatMap(({ id, method, access, reads }) =>
      access.kind === 'tenant'
        ? [{ id, method, permission: access.permission, ...(reads && { reads }) }]
        : [],
    ),
    operations: OPERATIONS,
    memberPermissions: INTERIM_MEMBER_PERMISSIONS,
  });
}

export async function startApi(
  env: Readonly<Record<string, string | undefined>>,
  options: ApiOptions = {},
): Promise<Api> {
  const routesOf =
    options.routes ??
    ((dependencies: RouteDependencies) => collectRoutes(routePackages(dependencies)));
  const config = loadConfig(ApiEnv, env);
  const log = options.log ?? stderrLog;
  // Checked before anything is opened.
  const auth = authSettings(config);
  const http: HttpConfig = {
    bodyLimitBytes: config.HTTP_BODY_LIMIT_BYTES,
    maxJsonDepth: config.HTTP_MAX_JSON_DEPTH,
    headersTimeoutMs: config.HTTP_HEADERS_TIMEOUT_MS,
    requestTimeoutMs: config.HTTP_REQUEST_TIMEOUT_MS,
    portTimeoutMs: config.HTTP_PORT_TIMEOUT_MS,
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
    handlerMarginMs: config.HTTP_HANDLER_MARGIN_MS,
    trustedProxies: config.HTTP_TRUSTED_PROXIES,
    allowedOrigins: [auth.origin],
    requestsPerMinute: config.HTTP_SESSION_REQUESTS_PER_MINUTE,
    denialsPerMinute: config.HTTP_SESSION_DENIALS_PER_MINUTE,
  };
  const policy = createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS });
  const database = {
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
  };
  const db = await createDb({
    ...{ ...database, user: config.DB_USER, password: config.DB_PASSWORD },
  });
  let authDb: AuthDb | undefined;
  try {
    // Before anything is served: what the code may ask for is there to be given to a role.
    assertDeployed(CATALOGUE, (await readStoredCatalogue(db)) as unknown as Stored);
    const preLogin = await createAuthDb({
      ...{ ...database, user: config.DB_AUTH_USER, password: config.DB_AUTH_PASSWORD },
    });
    authDb = preLogin;
    const { sessions, ports } = sessionParts({
      ...{ db, authDb: preLogin, log },
      auth: await createBetterAuthPort(preLogin, auth),
    });
    const routes = routesOf({
      // Ready once both pools answer: without either nobody gets in.
      ping: async () => {
        await Promise.all([db.ping(), preLogin.ping()]);
      },
      ...{ sessions, log },
    });
    assertServedPermissions(routes, options.testPermissions);
    const server = buildServer({
      routes,
      ports: {
        ...ports,
        policy,
        db,
        log,
        ...options.ports?.(db),
      },
      config: http,
    });
    const port = await server.listen({ host: config.HTTP_HOST, port: config.HTTP_PORT });
    return {
      port,
      routes,
      handlerTimeoutMs: handlerTimeoutMs(http),
      closeLimitMs: shutdownLimitMs(http),
      close: async () => {
        await server.close();
        await Promise.all([db.close(), preLogin.close()]);
      },
    };
  } catch (error) {
    await Promise.all([db.close(), authDb?.close()]);
    throw error;
  }
}
