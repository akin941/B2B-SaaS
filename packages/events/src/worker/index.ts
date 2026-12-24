/**
 * Runs the consumers. For the composition root alone (`event-worker-restricted`): whoever starts a
 * worker holds the connection to the jobs of every tenant.
 */
import { EventId, RequestId, TenantId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { longestAttemptMs, type AttemptLimits, type QueueDatabase } from '@aibos/db/bootstrap';
import { PgBoss, type JobResult, type JobWithMetadata } from 'pg-boss';
import type { Consumer } from '../consumer.ts';
import { LIBRARY } from './library.ts';
import { processJob, type Outcome } from './process.ts';

/**
 * Ids, names and reason codes; never a payload, a message of an error or anything it quotes. The
 * fields are those of the server's log (apps/server/src/logging.ts), which drops every other one:
 * `queue` is the consumer's name too, `count` how many attempts were made or how many jobs wait.
 */
export type LogEntry = Readonly<Record<string, unknown>> & { readonly event: string };

export interface WorkerPorts {
  /** As `app_runtime`: the handlers run in its transactions and see nothing else. */
  readonly db: Db;
  /** As `app_queue`: the library alone uses it. Both straight to PostgreSQL, not through a pooler. */
  readonly queue: QueueDatabase;
  readonly log: (entry: LogEntry) => void;
  /** What may be logged of an error: its kind and place, not its message. */
  readonly describeError: (error: unknown) => Readonly<Record<string, unknown>>;
}

export interface WorkerOptions extends WorkerPorts {
  readonly consumers: readonly Consumer[];
  /**
   * What `createDb` was given: the same object, so that the two cannot differ. The lease of a job
   * has to be longer than one attempt can take. While that may still commit, the queue must not hand
   * the job to somebody else: harmless, since the row in `app.processed_event` decides, but work for
   * nothing.
   */
  readonly limits: AttemptLimits;
  /** For tests: how often a queue is asked for jobs, and how often it is tidied up. */
  readonly intervals?: { readonly pollSeconds: number; readonly superviseSeconds: number };
}

export interface EventWorker {
  /** For how long `stop` takes at most, unless the database has gone silent. */
  readonly stopLimitMs: number;
  /** Takes no new job and waits for the running ones. It closes neither connection. */
  stop(): Promise<void>;
}

/** The worker cannot start. The message names consumers and settings, no value of the database. */
export class WorkerStartError extends Error {
  override readonly name = 'WorkerStartError';
}

/** What a job says about itself, as far as it has the form of an id: anything else may be a text. */
function idsOf(data: unknown): Record<string, string> {
  const { eventId, tenantId, requestId } = (data ?? {}) as Record<string, unknown>;
  const ids = [
    ['eventId', EventId.safeParse(eventId).data],
    ['tenantId', TenantId.safeParse(tenantId).data],
    ['requestId', RequestId.safeParse(requestId).data],
  ];
  return Object.fromEntries(ids.filter(([, id]) => id !== undefined)) as Record<string, string>;
}

/** A word of the library (`queue_backlog`), or nothing. */
const word = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z_]{1,64}$/.test(value) ? value : undefined;

/** A name that a migration gave, or nothing. */
const queueName = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z0-9_.]{1,100}$/.test(value) ? value : undefined;

/**
 * What the library says of a failed fetch or of its upkeep. A fetch hands over a plain copy of the
 * error, not an `Error`, so `describeError` finds no code in it: the server's SQLSTATE and the
 * queue are taken here, each only in its own form. A Node code such as EPIPE has five letters too;
 * only the server's errors have a severity. It never throws: an error's getters are anybody's code.
 */
function fromLibrary(error: unknown): Record<string, string> {
  try {
    const { code, severity, queue } = (error ?? {}) as Record<string, unknown>;
    const sqlstate =
      typeof severity === 'string' && typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)
        ? code
        : undefined;
    const name = queueName(queue);
    return { ...(sqlstate && { sqlstate }), ...(name && { queue: name }) };
  } catch {
    return {};
  }
}

/**
 * An event that is published to a queue nobody works on waits there for a year and is then deleted.
 * Another process may have its consumer; whoever reads the log can tell.
 */
async function reportUnattended(
  boss: PgBoss,
  consumers: readonly Consumer[],
  log: WorkerPorts['log'],
): Promise<void> {
  const attended = new Set(consumers.map(({ name }) => name));
  for (const { name } of await boss.getSubscriptions(undefined, { limit: 10_000 })) {
    if (attended.has(name)) continue;
    log({ event: 'queue-without-consumer', queue: queueName(name) });
  }
}

/** The queue of a consumer is made by a migration; here it is only looked at. */
async function assertQueue(boss: PgBoss, consumer: Consumer, limitMs: number): Promise<void> {
  const { name, type } = consumer;
  const refuse = (why: string): never => {
    throw new WorkerStartError(`Consumer ${name}: ${why}`);
  };
  const queue = await boss.getQueue(name);
  if (!queue) return refuse('no queue. Its migration calls app.create_event_consumer');
  const subscribers = await boss.getSubscriptions(type);
  if (!subscribers.some((subscription) => subscription.name === name)) {
    refuse(`its queue is not subscribed to ${type}`);
  }
  if (!queue.deadLetter) refuse('its queue has no dead letter queue');
  const leaseMs = (queue.expireInSeconds ?? 0) * 1000;
  if (leaseMs <= limitMs) {
    refuse(
      `a job is leased for ${String(leaseMs)} ms, and one attempt can take ${String(limitMs)} ms ` +
        'with this transaction limit',
    );
  }
}

/**
 * Starts the library and one loop per consumer, each with one job at a time.
 *
 * A job is refused for good (dead letter queue, no retry) where it is not what it says it is, and
 * tried again, later and later, where anything failed; after the last retry it is dead-lettered too.
 *
 * @throws WorkerStartError, DbCheckError; then nothing runs
 */
export async function startWorker(options: WorkerOptions): Promise<EventWorker> {
  const { db, queue, consumers, log, describeError } = options;
  const { pollSeconds, superviseSeconds } = options.intervals ?? {
    pollSeconds: 2,
    superviseSeconds: 60,
  };
  const limitMs = longestAttemptMs(options.limits);
  const names = consumers.map(({ name }) => name);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) throw new WorkerStartError(`Consumer ${twice} is there twice`);

  const boss = new PgBoss({
    ...LIBRARY,
    db: { executeSql: (text, values) => queue.executeSql(text, values) },
    superviseIntervalSeconds: superviseSeconds,
    monitorIntervalSeconds: superviseSeconds,
  });
  // Unheard, either would end the process. The library tries again by itself.
  boss.on('error', (error) => {
    log({ event: 'queue-error', ...describeError(error), ...fromLibrary(error) });
  });
  // Of a backlog the queue and the number. The rest of a warning can quote a statement with values.
  boss.on('warning', (warning) => {
    const { type, name, queuedCount } = warning.data as Record<string, unknown>;
    const backlog = Number.isInteger(queuedCount)
      ? { code: 'queue_backlog', queue: queueName(name), count: queuedCount }
      : { code: word(type) };
    log({ event: 'queue-warning', ...backlog });
  });

  /** What the queue is told. `output` is stored with the job, so it is a reason code and no more. */
  const settle = (consumer: Consumer, job: JobWithMetadata, outcome: Outcome): JobResult => {
    const { id, retryCount, retryLimit } = job;
    const entry = {
      queue: consumer.name,
      jobId: id,
      count: retryCount + 1,
      ...idsOf(job.data),
    };
    switch (outcome.kind) {
      case 'done':
      case 'duplicate':
        return { id, status: 'completed' };
      case 'rejected': {
        const { reason } = outcome;
        log({ event: 'job-rejected', ...entry, reason });
        return { id, status: 'deadletter', output: { reason } };
      }
      case 'failed': {
        const { reason, error } = outcome;
        const event = retryCount < retryLimit ? 'job-failed' : 'job-dead-lettered';
        log({ event, ...entry, reason, ...describeError(error) });
        return { id, status: 'failed', output: { reason } };
      }
    }
  };

  const stop = () => boss.stop({ graceful: true, timeout: limitMs });
  try {
    await boss.start().catch((error: unknown) => {
      const missing = /is not installed$|requires migrations$/;
      if (error instanceof Error && missing.test(error.message)) {
        throw new WorkerStartError('The tables of the queue are missing or too old: migrate first');
      }
      throw error;
    });
    for (const consumer of consumers) await assertQueue(boss, consumer, limitMs);
    await reportUnattended(boss, consumers, log);
    for (const consumer of consumers) {
      await boss.work(
        consumer.name,
        {
          ...{ batchSize: 1, includeMetadata: true, perJobResults: true },
          // The next one at once as long as there is one; else after a pause.
          ...{ pollingIntervalSeconds: pollSeconds, burstWhenBatchFull: true },
        },
        (jobs: JobWithMetadata[]) =>
          Promise.all(
            jobs.map(async (job) =>
              settle(consumer, job, await processJob(db, consumer, job.data)),
            ),
          ),
      );
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return { stopLimitMs: limitMs + 10_000, stop };
}
