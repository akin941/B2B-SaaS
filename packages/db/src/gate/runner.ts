/**
 * What every kind of `Db` runs its transactions with: configuration, checks at start-up, the pool,
 * the opening that is read back, the time limits and how a transaction ends. db.ts and auth-db.ts
 * only say which role they need and what opens a transaction for them.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Secret } from '@aibos/config';
import type { Transaction } from 'kysely';
import type pg from 'pg';
import { connectionFailure, DbCheckError } from './checks.ts';
import { Connections } from './connections.ts';
import {
  NestedTenantTxError,
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxRefusedError,
} from './errors.ts';
import { connectionClosed, described, send, Session } from './transaction.ts';
import { handOver, watchUnawaited } from './unawaited.ts';

export interface DbConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: Secret;
  /** Connections of this process. Default 10; 3 for `createAuthDb`. */
  readonly poolSize?: number;
  /**
   * For how long a connection may be used on the strength of one role check, in milliseconds. The
   * check is a snapshot: a privilege granted later works until the next one. Default one minute, at
   * most five.
   */
  readonly recheckIntervalMs?: number;
  /**
   * For how long one statement may run, in milliseconds. Default 30 seconds, at most 5 minutes: a
   * request has given up long before, while the statement still holds a connection and its locks.
   */
  readonly statementTimeoutMs?: number;
  /**
   * For how long the callback may go without a statement, in milliseconds. Default 5 seconds, at
   * most one minute. Less than the 10 seconds a call waits for a connection, so one stuck callback
   * does not fail the calls behind it.
   */
  readonly idleInTransactionTimeoutMs?: number;
  /**
   * For how long a transaction may be open at all, in milliseconds. Default one minute, at most
   * ten: room for two statements at their limit, while many short ones can no longer hold a
   * connection, and the locks and old row versions behind it, for good.
   */
  readonly transactionTimeoutMs?: number;
  /** Stored role or database settings that the deployment expects, for `assertRuntimeRole`. */
  readonly allowedRoleSettings?: readonly string[];
}

/** Names the fields that are wrong, never their values. */
export class DbConfigError extends Error {
  override readonly name = 'DbConfigError';
}

const PING_TIMEOUT_MS = 5_000;
const MAX_POOL_SIZE = 100;
const MAX_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const MAX_STATEMENT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_IDLE_TIMEOUT_MS = 60 * 1000;
const MAX_TRANSACTION_TIMEOUT_MS = 10 * 60 * 1000;
/** Read by the driver, and no option of ours can override them. */
const FOREIGN_SETTINGS = ['PGOPTIONS', 'PGREPLICATION', 'PGBINARY'];

function checkedConfig(config: DbConfig, defaultPoolSize: number) {
  const { host, port, database, user, password } = config;
  const {
    poolSize = defaultPoolSize,
    recheckIntervalMs = 60_000,
    allowedRoleSettings = [],
  } = config;
  const { statementTimeoutMs = 30_000, idleInTransactionTimeoutMs = 5_000 } = config;
  const { transactionTimeoutMs = 60_000 } = config;
  const text = (value: unknown) => typeof value === 'string' && value !== '';
  const integer = (value: number, max: number) =>
    Number.isInteger(value) && value >= 1 && value <= max;
  const valid = {
    host: text(host),
    port: integer(port, 65_535),
    database: text(database),
    user: text(user),
    password: password instanceof Secret,
    poolSize: integer(poolSize, MAX_POOL_SIZE),
    recheckIntervalMs: integer(recheckIntervalMs, MAX_RECHECK_INTERVAL_MS),
    // 0 would switch any of them off.
    statementTimeoutMs: integer(statementTimeoutMs, MAX_STATEMENT_TIMEOUT_MS),
    idleInTransactionTimeoutMs: integer(idleInTransactionTimeoutMs, MAX_IDLE_TIMEOUT_MS),
    transactionTimeoutMs: integer(transactionTimeoutMs, MAX_TRANSACTION_TIMEOUT_MS),
  };
  const wrong = Object.entries(valid).flatMap(([name, ok]) => (ok ? [] : [name]));
  if (wrong.length > 0) throw new DbConfigError(`Invalid database config: ${wrong.join(', ')}`);
  const inherited = FOREIGN_SETTINGS.filter((name) => (process.env[name] ?? '') !== '');
  if (inherited.length > 0) {
    throw new DbConfigError(`Must not be set in the environment: ${inherited.join(', ')}`);
  }
  return {
    connection: {
      ...{ host, port, database, user, password },
      ...{ poolSize, recheckIntervalMs, allowedRoleSettings },
    },
    limits: { statementTimeoutMs, idleInTransactionTimeoutMs, transactionTimeoutMs },
  };
}

type Limits = ReturnType<typeof checkedConfig>['limits'];

/** What makes a transaction one of a tenant, of a person or of nobody yet. */
export interface Opening {
  /** One statement; it also answers what the transaction has now. */
  readonly text: string;
  readonly values: readonly unknown[];
  /** What it must answer, column by column. */
  readonly expected: Readonly<Record<string, string>>;
}

/** One kind of `Db`. */
export interface Kind {
  /** What its role executes outside `pg_catalog`: all of it and nothing else. */
  readonly functions: readonly string[];
  /** The policies of its role that let every row through on purpose. */
  readonly openPolicies: readonly string[];
  readonly searchPath: string;
  readonly poolSize: number;
  /** For nobody that exists: only whether the database opens as asked. */
  readonly trial: Opening;
}

/**
 * Begins, with the settings that carry nothing of the caller. As utility statements, because the
 * openers cannot set the `search_path` of their caller: their own is fixed and restored when they
 * return. Without `pg_temp` in the path PostgreSQL would look there first.
 */
const begin = (searchPath: string, limits: Limits): string =>
  `BEGIN;
   SET LOCAL search_path = ${searchPath};
   SET LOCAL statement_timeout = ${String(limits.statementTimeoutMs)};
   SET LOCAL idle_in_transaction_session_timeout = ${String(limits.idleInTransactionTimeoutMs)};
   SET LOCAL transaction_timeout = ${String(limits.transactionTimeoutMs)}`;

async function rolledBack(client: pg.PoolClient): Promise<boolean> {
  try {
    await send(client, 'ROLLBACK');
    return true;
  } catch {
    return false;
  }
}

/** The open transaction this code runs in, of whichever kind: one at a time, whoever owns it. */
const current = new AsyncLocalStorage<{ readonly runner: Runner; readonly session: Session }>();

const inFailedTransaction = () => current.getStore()?.session.hasFailed === true;

const openTransaction = () => {
  const store = current.getStore();
  return store?.session.isOpen ? store : undefined;
};

/**
 * Rejects when the connection is gone and the callback does not end by itself: the server ends a
 * transaction in which nothing happens, but it cannot end the callback.
 */
function abandoned(client: pg.PoolClient, session: Session, limitMs: number) {
  const { promise, reject } = Promise.withResolvers<never>();
  let timer: NodeJS.Timeout | undefined;
  const check = () => {
    const left = limitMs - session.idleFor;
    if (left > 0) {
      timer = setTimeout(check, left);
      return;
    }
    reject(connectionClosed(session.lost?.cause));
  };
  const onLost = (error?: unknown) => {
    if (session.lost) return;
    session.connectionLost(error);
    check();
  };
  client.on('error', onLost);
  client.on('end', onLost);
  return {
    promise,
    stop: () => {
      clearTimeout(timer);
      client.off('error', onLost);
      client.off('end', onLost);
    },
  };
}

/** The transactions of one `Db`. It never leaves this directory. */
export class Runner {
  readonly #connections: Connections;
  readonly #limits: Limits;
  readonly #searchPath: string;

  private constructor(connections: Connections, limits: Limits, searchPath: string) {
    this.#connections = connections;
    this.#limits = limits;
    this.#searchPath = searchPath;
  }

  /**
   * Opens the pool and makes every check, on connections made the way the later ones are; where
   * one fails there is no runner and no connection.
   */
  static async start(config: DbConfig, kind: Kind): Promise<Runner> {
    const { connection, limits } = checkedConfig(config, kind.poolSize);
    const connections = new Connections({
      ...connection,
      ...{ functions: kind.functions, openPolicies: kind.openPolicies },
    });
    const runner = new Runner(connections, limits, kind.searchPath);
    watchUnawaited(inFailedTransaction);
    try {
      await connections.start();
      await runner.#try(kind.trial);
    } catch (error) {
      await connections.end();
      throw error;
    }
    return runner;
  }

  /** Two messages. What the database says it set must be what it was asked for. */
  async #open(client: pg.PoolClient, { text, values, expected }: Opening): Promise<void> {
    let row: Record<string, unknown> | undefined;
    try {
      await client.query(begin(this.#searchPath, this.#limits));
      [row] = (await send(client, text, values)).rows;
    } catch (error) {
      throw described(error);
    }
    const wanted = Object.entries({ ...expected, path: this.#searchPath });
    if (!wanted.every(([column, value]) => row?.[column] === value)) {
      throw new DbCheckError('opener', 'the transaction was not opened as asked');
    }
  }

  /** Opens a transaction and runs nothing in it. */
  async #try(opening: Opening): Promise<void> {
    const client = await this.#connections.acquire();
    let reusable = false;
    try {
      await this.#open(client, opening);
      reusable = await rolledBack(client);
    } catch (error) {
      if (error instanceof DbCheckError || error instanceof TenantTxAbortedError) throw error;
      // The SQLSTATE alone: the server's text may quote values.
      const code = (error as { code?: unknown } | null)?.code;
      const known = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
      throw new DbCheckError(
        'opener',
        `no transaction could be opened${known ? ` (SQLSTATE ${code})` : ''}`,
      );
    } finally {
      this.#connections.release(client, reusable);
    }
  }

  async run<T>(opening: Opening, fn: (tx: Transaction<object>) => Promise<T>): Promise<T> {
    if (openTransaction()) throw new NestedTenantTxError();

    const client = await this.#connections.acquire();
    // Destroyed unless the server has confirmed that the transaction is over.
    let reusable = false;
    try {
      await this.#open(client, opening);
      const session = new Session(client);
      const lost = abandoned(client, session, this.#limits.idleInTransactionTimeoutMs);
      let result: T;
      try {
        const running = current.run({ runner: this, session }, async () => fn(session.tx));
        result = await Promise.race([running, lost.promise]);
      } catch (error) {
        await session.close();
        reusable = await rolledBack(client);
        handOver(error);
        throw error;
      } finally {
        lost.stop();
      }
      const { pending } = await session.close();
      const { failure } = session;
      if (failure || pending) {
        reusable = await rolledBack(client);
        if (failure) {
          throw new TenantTxAbortedError(
            'A statement failed and the callback resolved: nothing was committed',
            { cause: failure.error },
          );
        }
        throw new TenantTxClosedError(
          'A query was still running when the callback resolved: await every query',
        );
      }
      // Known before the COMMIT is sent: nothing can have been committed.
      if (session.lost) throw connectionClosed(session.lost.cause);
      const { command } = await send(client, 'COMMIT');
      reusable = true;
      // How PostgreSQL answers a COMMIT in a transaction that has failed without our noticing.
      if (command !== 'COMMIT') throw new TenantTxAbortedError('Nothing was committed');
      session.committed();
      return result;
    } finally {
      this.#connections.release(client, reusable);
    }
  }

  async ping(): Promise<void> {
    // A second connection while one is held: the pool could wait for itself.
    if (openTransaction()) {
      throw new TenantTxRefusedError('ping() inside an open transaction');
    }
    const { promise: late, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      reject(new DbCheckError('connection', 'ping did not finish in time'));
    }, PING_TIMEOUT_MS);
    // As a whole: the wait for a connection and its check count too. What comes later still
    // returns its connection, and the race has already heard its failure.
    try {
      await Promise.race([this.#answered(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #answered(): Promise<void> {
    // The same way as a transaction, so a failed role check shows here too.
    const client = await this.#connections.acquire();
    let reusable = false;
    try {
      // The driver's own limit: a connection that has gone silent would never answer at all.
      const query: pg.QueryConfig & { query_timeout: number } = {
        text: 'SELECT 1',
        query_timeout: PING_TIMEOUT_MS,
      };
      await client.query(query).catch((error: unknown) => {
        throw connectionFailure(error);
      });
      reusable = true;
    } finally {
      this.#connections.release(client, reusable);
    }
  }

  async close(): Promise<void> {
    if (openTransaction()?.runner === this) {
      throw new TenantTxRefusedError(
        'close() inside an open transaction of the same Db would wait for itself',
      );
    }
    await this.#connections.end();
  }
}
