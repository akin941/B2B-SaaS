/**
 * The connection of the job library, as `app_queue`: another role, pool and secret than those of the
 * two gates. It runs whatever SQL the library sends, for the jobs of all tenants, and that role can
 * reach nothing but the tables of the queue. Handlers never get it.
 */
import { Secret } from '@aibos/config';
import type pg from 'pg';
import { Connections } from './gate/connections.ts';
import { DbConfigError, type DbConfig } from './gate/runner.ts';
import { QUEUE_CLOCK } from './role-assert.ts';

/** `poolSize` is 4 by default. The library may be reached directly alone, never through a pooler. */
export type QueueDatabaseConfig = Pick<
  DbConfig,
  'host' | 'port' | 'database' | 'user' | 'password' | 'poolSize' | 'allowedRoleSettings'
>;

export interface QueueDatabase {
  /**
   * One message of the library, on any connection of the pool. A failed one costs its connection,
   * because a message may have opened a transaction. Rejects with `DbCheckError` where there is no
   * connection whose role passes the check, else with the driver's error.
   */
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  /** Takes no new message, and resolves when the running ones are done. */
  close(): Promise<void>;
}

/** The longest message is one round of maintenance; a connection gone silent must not hold it up. */
const ANSWER_TIMEOUT_MS = 60_000;
const RECHECK_INTERVAL_MS = 60_000;

/**
 * Opens the pool and checks, on the first connection, on every new one and again after a minute,
 * that the role is what `app_queue` should be: the same check as at the gates, with its own list.
 *
 * @throws DbConfigError, AllowedRoleSettingsError, DbCheckError
 */
export async function createQueueDatabase(config: QueueDatabaseConfig): Promise<QueueDatabase> {
  const { host, port, database, user, password, poolSize = 4, allowedRoleSettings = [] } = config;
  // The other fields are texts of the same variables as those of the gate, which checks them all.
  if (!(password instanceof Secret) || !Number.isInteger(poolSize) || poolSize < 1) {
    throw new DbConfigError('Invalid queue database config: password or poolSize');
  }
  const connections = new Connections({
    ...{ host, port, database, user, password, poolSize, allowedRoleSettings },
    recheckIntervalMs: RECHECK_INTERVAL_MS,
    ...{ functions: [QUEUE_CLOCK], openPolicies: [] },
  });
  try {
    await connections.start();
  } catch (error) {
    await connections.end();
    throw error;
  }
  return Object.freeze({
    executeSql: async (text: string, values?: unknown[]) => {
      const client = await connections.acquire();
      let reusable = false;
      try {
        const query: pg.QueryConfig & { query_timeout: number } = {
          text,
          ...(values && { values }),
          query_timeout: ANSWER_TIMEOUT_MS,
        };
        const result = await client.query<Record<string, unknown>>(query);
        reusable = true;
        return result;
      } finally {
        connections.release(client, reusable);
      }
    },
    close: () => connections.end(),
  });
}
