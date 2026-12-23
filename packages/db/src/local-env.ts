/**
 * Connection settings of the local and CI Compose database, for the command line entry and the
 * test support. The application gets its settings from its own configuration, never from here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type pg from 'pg';

export const repositoryRoot = resolve(import.meta.dirname, '../../..');
export const composeDirectory = resolve(repositoryRoot, 'infra/compose');

export type LocalRole = 'superuser' | 'app_owner' | 'app_runtime' | 'app_auth' | 'app_queue';
export type Env = Readonly<Record<string, string | undefined>>;

/** Same precedence as Compose: the shell wins over infra/compose/.env. */
export function localEnv(): Env {
  const file = resolve(composeDirectory, '.env');
  return { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env };
}

export const databaseHost = (env: Env): string => env['AIBOS_DB_HOST'] ?? '127.0.0.1';

export function composeProject(env: Env): string {
  const named = env['COMPOSE_PROJECT_NAME'];
  if (named !== undefined && named !== '') return named;
  const compose = readFileSync(resolve(composeDirectory, 'compose.dev.yml'), 'utf8');
  return /^name:\s*(\S+)/m.exec(compose)?.[1] ?? '';
}

export interface LocalTarget {
  role: LocalRole;
  database?: string;
  /** `pooler` goes through PgBouncer, which app_runtime and app_auth alone can use. */
  via?: 'direct' | 'pooler';
}

export function localConnection(
  { role, database = 'aibos', via = 'direct' }: LocalTarget,
  env: Env = localEnv(),
): pg.ClientConfig {
  const user = role === 'superuser' ? 'postgres' : role;
  const port =
    via === 'pooler' ? (env['AIBOS_POOLER_PORT'] ?? 56432) : (env['AIBOS_DB_PORT'] ?? 55432);
  const secret = resolve(composeDirectory, '.secrets', `${user}_password`);
  return {
    host: databaseHost(env),
    port: Number(port),
    database,
    user,
    password: readFileSync(secret, 'utf8').trimEnd(),
    connectionTimeoutMillis: 5000,
  };
}
