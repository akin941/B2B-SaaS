/** Connections to the Compose database for the integration tests. */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';

const compose = resolve(import.meta.dirname, '../../../infra/compose');
const envFile = resolve(compose, '.env');
// Same precedence as Compose: the shell wins over infra/compose/.env.
const env = {
  ...(existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}),
  ...process.env,
};

export type Role = 'postgres' | 'app_owner' | 'app_runtime' | 'app_auth' | 'app_queue';

export interface Target {
  user: string;
  password?: string;
  /** Through the transaction-mode pooler instead of straight to PostgreSQL. */
  pooled?: boolean;
  database?: string;
}

export const password = (role: Role): string =>
  readFileSync(resolve(compose, '.secrets', `${role}_password`), 'utf8');

export async function connectAs({
  user,
  password,
  pooled,
  database = 'aibos',
}: Target): Promise<pg.Client> {
  const port = pooled ? (env['AIBOS_POOLER_PORT'] ?? 56432) : (env['AIBOS_DB_PORT'] ?? 55432);
  const client = new pg.Client({
    host: '127.0.0.1',
    port: Number(port),
    database,
    user,
    password,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

export const connect = (role: Role, options: { pooled?: boolean } = {}): Promise<pg.Client> =>
  connectAs({ user: role, password: password(role), ...options });

/** Name prefix unique to this test run, so that tests only ever drop their own objects. */
export const prefix = (): string => `t_${randomBytes(6).toString('hex')}`;
