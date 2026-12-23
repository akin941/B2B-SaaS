/** `withTenantTx`: the one way to tenant data. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Secret } from '@aibos/config';
import { newId, type TenantContext } from '@aibos/contracts';
import type pg from 'pg';
import { connectionFailure, DbCheckError } from './checks.ts';
import { Connections } from './connections.ts';
import { actorId, assertIssued, registerDb } from './context.ts';
import type { Db } from './contract.ts';
import {
  NestedTenantTxError,
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxRefusedError,
} from './errors.ts';
import { connectionClosed, described, send, Session, type TenantTx } from './transaction.ts';
import { handOver, watchUnawaited } from './unawaited.ts';

export interface DbConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: Secret;
  /** Connections of this process. Default 10. */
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

const MAX_POOL_SIZE = 100;
const MAX_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const MAX_STATEMENT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_IDLE_TIMEOUT_MS = 60 * 1000;
const MAX_TRANSACTION_TIMEOUT_MS = 10 * 60 * 1000;
/** Read by the driver, and no option of ours can override them. */
const FOREIGN_SETTINGS = ['PGOPTIONS', 'PGREPLICATION', 'PGBINARY'];

function checkedConfig(config: DbConfig) {
  const { host, port, database, user, password } = config;
  const { poolSize = 10, recheckIntervalMs = 60_000, allowedRoleSettings = [] } = config;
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

const PING_TIMEOUT_MS = 5_000;
const SEARCH_PATH = 'pg_catalog, app, pg_temp';

/**
 * Begins, with the settings that carry nothing of the caller. As utility statements, because the
 * opener below cannot set the `search_path` of its caller: its own is fixed and restored when it
 * returns. Without `pg_temp` in the path PostgreSQL would look there first.
 */
const begin = (limits: Limits): string =>
  `BEGIN;
   SET LOCAL search_path = ${SEARCH_PATH};
   SET LOCAL statement_timeout = ${String(limits.statementTimeoutMs)};
   SET LOCAL idle_in_transaction_session_timeout = ${String(limits.idleInTransactionTimeoutMs)};
   SET LOCAL transaction_timeout = ${String(limits.transactionTimeoutMs)}`;

/**
 * Sets the tenant and the actor for this transaction alone. The function refuses a second call, and
 * nothing else that app_runtime can run in a SELECT sets either.
 */
const OPEN = `SELECT app.open_tenant_transaction($1::pg_catalog.uuid, $2::pg_catalog.text),
  pg_catalog.current_setting('app.tenant_id', true) AS tenant,
  pg_catalog.current_setting('app.actor_id', true) AS actor,
  pg_catalog.current_setting('search_path') AS path`;

/** Two messages. What the database says it set must be what it was asked for. */
async function open(client: pg.PoolClient, limits: Limits, tenant: string, actor: string) {
  let row: Record<string, unknown> | undefined;
  try {
    await client.query(begin(limits));
    [row] = (await send(client, OPEN, [tenant, actor])).rows;
  } catch (error) {
    throw described(error);
  }
  if (row?.['tenant'] !== tenant || row['actor'] !== actor || row['path'] !== SEARCH_PATH) {
    throw new DbCheckError('opener', 'the transaction has another tenant, actor or search_path');
  }
}

async function rolledBack(client: pg.PoolClient): Promise<boolean> {
  try {
    await send(client, 'ROLLBACK');
    return true;
  } catch {
    return false;
  }
}

/** The open transaction this code runs in, of whichever `Db`: one at a time, whoever owns it. */
const current = new AsyncLocalStorage<{ readonly db: Db; readonly session: Session }>();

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

class TenantDb implements Db {
  readonly #connections: Connections;
  readonly #limits: Limits;

  constructor(connections: Connections, limits: Limits) {
    this.#connections = connections;
    this.#limits = limits;
    Object.freeze(this);
  }

  async withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    assertIssued(this, ctx);
    if (openTransaction()) throw new NestedTenantTxError();

    const client = await this.#connections.acquire();
    // Destroyed unless the server has confirmed that the transaction is over.
    let reusable = false;
    try {
      await open(client, this.#limits, ctx.tenantId, actorId(ctx.actor));
      const session = new Session(client);
      const lost = abandoned(client, session, this.#limits.idleInTransactionTimeoutMs);
      let result: T;
      try {
        const running = current.run({ db: this, session }, async () => fn(session.tx));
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
      throw new TenantTxRefusedError('ping() inside an open tenant transaction');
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
    if (openTransaction()?.db === this) {
      throw new TenantTxRefusedError(
        'close() inside an open transaction of the same Db would wait for itself',
      );
    }
    await this.#connections.end();
  }
}

/** A tenant that does not exist, and no statement: only whether the database opens as asked. */
async function tryOpening(connections: Connections, limits: Limits): Promise<void> {
  const client = await connections.acquire();
  let reusable = false;
  try {
    await open(client, limits, newId(), 'system:start-up');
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
    connections.release(client, reusable);
  }
}

/**
 * Opens the pool and checks, on connections made the way the application's are: PostgreSQL 18, a
 * role that cannot get around row-level security, no tenant already set, no session setting
 * passing from one client to another, and a transaction that opens for the tenant it is asked for. If one fails there is no `Db`. No check can be left out, and
 * the role is checked again on every new connection and after every `recheckIntervalMs`. The
 * first call in a process adds an `unhandledRejection` listener (unawaited.ts).
 *
 * @throws DbConfigError, AllowedRoleSettingsError, DbCheckError (`opener` where the trial
 * transaction fails), and TenantTxAbortedError where a time limit is too short even for that one
 */
export async function createDb(config: DbConfig): Promise<Db> {
  const { connection, limits } = checkedConfig(config);
  const connections = new Connections(connection);
  watchUnawaited(() => current.getStore()?.session.hasFailed === true);
  try {
    await connections.start();
    await tryOpening(connections, limits);
  } catch (error) {
    await connections.end();
    throw error;
  }
  const db = new TenantDb(connections, limits);
  registerDb(db);
  return db;
}
