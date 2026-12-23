/** `worker` mode: the database checks for both roles, then the consumers of all packages. */
import { loadConfig } from '@aibos/config';
import { createDb, createQueueDatabase } from '@aibos/db/bootstrap';
import type { Consumer } from '@aibos/events';
import { startWorker } from '@aibos/events/worker';
import { WorkerEnv } from './config.ts';
import { errorFields, safely, stderrLog } from './http/log.ts';

/** What acts on events. The task that adds a consumer adds the migration for its queue as well. */
const CONSUMERS: readonly Consumer[] = [];

export interface WorkerProcess {
  readonly consumers: number;
  /** For how long `close` may take at most. */
  readonly closeLimitMs: number;
  /** Takes no new job, finishes the running ones, then closes both pools. */
  close(): Promise<void>;
}

export async function runWorker(
  env: Readonly<Record<string, string | undefined>>,
  consumers: readonly Consumer[] = CONSUMERS,
): Promise<WorkerProcess> {
  const config = loadConfig(WorkerEnv, env);
  const server = { host: config.DB_HOST, port: config.DB_PORT, database: config.DB_NAME };
  const limits = {
    transactionTimeoutMs: config.DB_TRANSACTION_TIMEOUT_MS,
    answerTimeoutMs: 5_000,
  };
  const db = await createDb({
    ...server,
    ...limits,
    ...{ user: config.DB_USER, password: config.DB_PASSWORD },
  });
  try {
    const queue = await createQueueDatabase({
      ...server,
      ...{ user: config.DB_QUEUE_USER, password: config.DB_QUEUE_PASSWORD },
    });
    try {
      const worker = await startWorker({
        ...{ db, queue, consumers, limits },
        log: safely(stderrLog),
        describeError: errorFields,
      });
      return {
        consumers: consumers.length,
        closeLimitMs: worker.stopLimitMs,
        close: async () => {
          await worker.stop();
          await queue.close();
          await db.close();
        },
      };
    } catch (error) {
      await queue.close();
      throw error;
    }
  } catch (error) {
    await db.close();
    throw error;
  }
}
