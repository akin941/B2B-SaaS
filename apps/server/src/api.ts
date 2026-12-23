/** `api` mode: the database checks, then the server; on the way out, the other way round. */
import { createInterimPolicy } from '@aibos/authz';
import { loadConfig } from '@aibos/config';
import type { Db } from '@aibos/db';
import { createDb } from '@aibos/db/bootstrap';
import { authSettings, type SessionResolver, type TenantContextResolver } from '@aibos/identity';
import type { RouteDefinition } from '@aibos/registry';
import { ApiEnv } from './config.ts';
import type { GuardPorts } from './http/guard.ts';
import { stderrLog, type Log } from './logging.ts';
import { buildServer, handlerTimeoutMs, shutdownLimitMs, type HttpConfig } from './http/server.ts';
import {
  collectRoutes,
  INTERIM_MEMBER_PERMISSIONS,
  routePackages,
  type RouteDependencies,
} from './routes.ts';

const noSessions: SessionResolver = { resolve: () => Promise.resolve(null) };
const noTenants: TenantContextResolver = { resolve: () => Promise.resolve(null) };

export interface Api {
  readonly port: number;
  /** What a handler has, from the same transaction limit that the gate was given. */
  readonly handlerTimeoutMs: number;
  /** For how long `close` may take at most. */
  readonly closeLimitMs: number;
  /** Takes no new request, finishes the running ones, then closes the pool. */
  close(): Promise<void>;
}

export interface ApiOptions {
  /** Where the server writes; standard error unless a test says otherwise. */
  readonly log?: Log;
  readonly routes?: (dependencies: RouteDependencies) => readonly RouteDefinition[];
  /** Who is calling. Until A1-04b: nobody, so only public routes answer. */
  readonly ports?: (db: Db) => Partial<Pick<GuardPorts, 'sessions' | 'tenants' | 'policy'>>;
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
  // Checked before anything is opened; what they are for comes with the port (A1-04b).
  authSettings(config);
  const http: HttpConfig = {
    bodyLimitBytes: config.HTTP_BODY_LIMIT_BYTES,
    maxJsonDepth: config.HTTP_MAX_JSON_DEPTH,
    headersTimeoutMs: config.HTTP_HEADERS_TIMEOUT_MS,
    requestTimeoutMs: config.HTTP_REQUEST_TIMEOUT_MS,
    portTimeoutMs: config.HTTP_PORT_TIMEOUT_MS,
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
    handlerMarginMs: config.HTTP_HANDLER_MARGIN_MS,
    trustedProxies: config.HTTP_TRUSTED_PROXIES,
  };
  const policy = createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS });
  const db = await createDb({
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
  });
  try {
    const server = buildServer({
      routes: routesOf({ ping: () => db.ping(), log }),
      ports: {
        sessions: noSessions,
        tenants: noTenants,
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
      handlerTimeoutMs: handlerTimeoutMs(http),
      closeLimitMs: shutdownLimitMs(http),
      close: async () => {
        await server.close();
        await db.close();
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}
