/** The connection pool. It never leaves this directory. */
import pg from 'pg';
import type { Secret } from '@aibos/config';
import { answerWithin, destroy } from './answer.ts';
import {
  checkConnection,
  connectionFailure,
  DbCheckError,
  probeSessionIsolation,
  type CheckClient,
  type ProbeClient,
} from './checks.ts';

export interface ConnectionOptions {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: Secret;
  readonly poolSize: number;
  readonly recheckIntervalMs: number;
  readonly allowedRoleSettings: readonly string[];
  /** What the role must execute, and nothing else. */
  readonly functions: readonly string[];
  /** Policies that let every row through on purpose. */
  readonly openPolicies: readonly string[];
}

/** For opening a connection, and for waiting until one of the pool is free. */
export const TIMEOUT_MS = 10_000;

/**
 * For each statement of the role check and of the start-up probe. More than the server gives itself
 * for the check (checks.ts), so that this strikes only a connection that has gone silent.
 */
export const CHECK_TIMEOUT_MS = 5_000;

const ignore = (): void => undefined;

const bounded = (client: pg.PoolClient): CheckClient => ({
  query: (text, values) => answerWithin(CHECK_TIMEOUT_MS, client, client.query(text, values)),
});

export class Connections {
  readonly #pool: pg.Pool;
  readonly #client: pg.ClientConfig;
  readonly #options: ConnectionOptions;
  /** When each connection passed the checks. */
  readonly #checkedAt = new WeakMap<pg.PoolClient, number>();
  /** A failure on one connection makes every earlier check worthless: the role is shared. */
  #distrustedAt = -Infinity;
  #ended: Promise<void> | undefined;

  constructor(options: ConnectionOptions) {
    const { host, port, database, user, password, poolSize } = options;
    this.#options = options;
    this.#client = {
      ...{ host, port, database, user },
      // A function, so that the driver keeps no copy among its options.
      password: () => password.reveal(),
      connectionTimeoutMillis: TIMEOUT_MS,
      // What the driver would otherwise take from the environment. TLS is not here yet: until the
      // deployment decides, the driver follows PGSSLMODE (README.md).
      application_name: 'aibos',
      client_encoding: 'UTF8',
      sslnegotiation: 'postgres',
    };
    this.#pool = new pg.Pool({ ...this.#client, max: poolSize });
    // An idle connection that breaks: the pool has already dropped it.
    this.#pool.on('error', ignore);
  }

  /** All checks, on connections made the way every later one is made. */
  async start(): Promise<void> {
    this.release(await this.acquire(), true);
    await probeSessionIsolation(async () => {
      const probe = new pg.Client(this.#client);
      probe.on('error', ignore);
      await probe.connect();
      return {
        query: (text) => answerWithin(CHECK_TIMEOUT_MS, probe, probe.query(text)),
        processID: (probe as ProbeClient).processID,
        end: async () => {
          const ended = probe.end();
          destroy(probe);
          await ended;
        },
      };
    });
  }

  /** A connection whose role passed the checks less than an interval ago. */
  async acquire(): Promise<pg.PoolClient> {
    if (this.#ended) throw new DbCheckError('connection', 'this Db is closed');
    const client = await this.#pool.connect().catch((error: unknown) => {
      throw connectionFailure(error);
    });
    // The pool listens only while it holds the connection; unheard, its loss ends the process.
    // Whoever uses the connection next gets the error.
    client.on('error', ignore);
    const checkedAt = this.#checkedAt.get(client) ?? -Infinity;
    const now = performance.now();
    if (checkedAt > this.#distrustedAt && now - checkedAt < this.#options.recheckIntervalMs) {
      return client;
    }
    try {
      const { allowedRoleSettings, functions, openPolicies } = this.#options;
      await checkConnection(bounded(client), allowedRoleSettings, functions, openPolicies);
      this.#checkedAt.set(client, now);
      return client;
    } catch (error) {
      this.#distrustedAt = performance.now();
      this.release(client, false);
      throw error;
    }
  }

  /**
   * Not reusable, or not needed any more because the pool is ending: closed here and now, so that
   * whoever waits for its place, or for `end`, gets on.
   */
  release(client: pg.PoolClient, reusable: boolean): void {
    client.release(!reusable);
    client.off('error', ignore);
    if (!reusable || this.#ended) destroy(client);
  }

  end(): Promise<void> {
    this.#ended ??= this.#pool.end();
    return this.#ended;
  }
}
