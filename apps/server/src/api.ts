/** `api` mode: the database checks, then the server; on the way out, the other way round. */
import { createInterimPolicy } from '@aibos/authz';
import { loadConfig } from '@aibos/config';
import { createDb } from '@aibos/db/bootstrap';
import type { SessionResolver, TenantContextResolver } from '@aibos/identity';
import type { RouteDefinition } from '@aibos/registry';
import type { AddressInfo } from 'node:net';
import { ApiEnv } from './config.ts';
import { stderrLog } from './http/log.ts';
import { buildServer, requestTimeoutMs, type HttpConfig } from './http/server.ts';
import {
  collectRoutes,
  INTERIM_MEMBER_PERMISSIONS,
  routePackages,
  type RouteDependencies,
} from './routes.ts';

/** Until A1-04b: nobody is signed in, so only public routes answer. */
const noSessions: SessionResolver = { resolve: () => Promise.resolve(null) };
const noTenants: TenantContextResolver = { resolve: () => Promise.resolve(null) };

export interface Api {
  readonly port: number;
  /** For how long `close` may reasonably take. */
  readonly closeLimitMs: number;
  /** Takes no new request, finishes the running ones, then closes the pool. */
  close(): Promise<void>;
}

export async function startApi(
  env: Readonly<Record<string, string | undefined>>,
  routesOf: (dependencies: RouteDependencies) => readonly RouteDefinition[] = (dependencies) =>
    collectRoutes(routePackages(dependencies)),
): Promise<Api> {
  const config = loadConfig(ApiEnv, env);
  const http: HttpConfig = {
    bodyLimitBytes: config.HTTP_BODY_LIMIT_BYTES,
    maxJsonDepth: config.HTTP_MAX_JSON_DEPTH,
    headersTimeoutMs: config.HTTP_HEADERS_TIMEOUT_MS,
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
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
    const app = buildServer({
      routes: routesOf({ ping: () => db.ping() }),
      ports: { sessions: noSessions, tenants: noTenants, policy, db, log: stderrLog },
      config: http,
    });
    await app.listen({ host: config.HTTP_HOST, port: config.HTTP_PORT });
    return {
      port: (app.server.address() as AddressInfo).port,
      closeLimitMs: requestTimeoutMs(http) + 5_000,
      close: async () => {
        await app.close();
        await db.close();
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}
