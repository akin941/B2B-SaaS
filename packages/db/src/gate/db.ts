/** `withTenantTx`: the one way to tenant data. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Secret } from '@aibos/config';
import type { TenantContext } from '@aibos/contracts';
import type pg from 'pg';
import { Connections } from './connections.ts';
import { actorId, assertIssued, registerDb } from './context.ts';
import { NestedTenantTxError, TenantTxAbortedError, TenantTxClosedError } from './errors.ts';
import { send, Session, type TenantTx } from './transaction.ts';

export interface Db {
  /**
   * Runs `fn` in one transaction of the tenant of `ctx`. Its result is returned only after the
   * COMMIT; if it rejects, everything is rolled back and that very error is thrown.
   *
   * `tx` ends with the call. Await every query, and give `tx` to the services that `fn` calls:
   * a second `withTenantTx` inside it is an error, also for the same tenant.
   *
   * @throws TenantContextError `ctx` was not issued for this `Db`; no connection is taken
   * @throws NestedTenantTxError
   * @throws TenantTxClosedError a query was still running when `fn` resolved; it is rolled back
   * @throws TenantTxAbortedError `fn` hid a failed statement; everything is rolled back
   */
  withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Takes no new transaction, and resolves when the running ones are done. */
  close(): Promise<void>;
}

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
   * check is a snapshot: a privilege granted later works at once. Default one minute, at most one
   * hour.
   */
  readonly recheckIntervalMs?: number;
  /** Stored role or database settings that the deployment expects, for `assertRuntimeRole`. */
  readonly allowedRoleSettings?: readonly string[];
}

/** Names the fields that are wrong, never their values. */
export class DbConfigError extends Error {
  override readonly name = 'DbConfigError';
}

const MAX_POOL_SIZE = 100;
const MAX_RECHECK_INTERVAL_MS = 60 * 60 * 1000;

function checkedConfig(config: DbConfig) {
  const { host, port, database, user, password } = config;
  const { poolSize = 10, recheckIntervalMs = 60_000, allowedRoleSettings = [] } = config;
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
  };
  const wrong = Object.entries(valid).flatMap(([name, ok]) => (ok ? [] : [name]));
  if (wrong.length > 0) throw new DbConfigError(`Invalid database config: ${wrong.join(', ')}`);
  const connection = { host, port, database, user, password };
  return { ...connection, poolSize, recheckIntervalMs, allowedRoleSettings };
}

/**
 * The first statement of every transaction, for this transaction alone. It never relies on a value
 * being unset or stored. Without `pg_temp` in the path PostgreSQL would look there first.
 */
const OPEN = `SELECT pg_catalog.set_config('app.tenant_id', $1, true),
  pg_catalog.set_config('app.actor_id', $2, true),
  pg_catalog.set_config('search_path', 'pg_catalog, app, pg_temp', true)`;

async function rolledBack(client: pg.PoolClient): Promise<boolean> {
  try {
    await send(client, 'ROLLBACK');
    return true;
  } catch {
    return false;
  }
}

class TenantDb implements Db {
  readonly #connections: Connections;
  readonly #current = new AsyncLocalStorage<Session>();

  constructor(connections: Connections) {
    this.#connections = connections;
    Object.freeze(this);
  }

  async withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    assertIssued(this, ctx);
    if (this.#current.getStore()?.isOpen) throw new NestedTenantTxError();

    const client = await this.#connections.acquire();
    // Destroyed unless the server has confirmed that the transaction is over.
    let reusable = false;
    try {
      await send(client, 'BEGIN');
      await send(client, OPEN, [ctx.tenantId, actorId(ctx.actor)]);
      const session = new Session(client);
      let result: T;
      try {
        result = await this.#current.run(session, async () => fn(session.tx));
      } catch (error) {
        await session.close();
        reusable = await rolledBack(client);
        throw error;
      }
      if ((await session.close()).pending) {
        reusable = await rolledBack(client);
        throw new TenantTxClosedError(
          'A query was still running when the callback resolved: await every query',
        );
      }
      const { command } = await send(client, 'COMMIT');
      reusable = true;
      // How PostgreSQL answers a COMMIT after a statement has failed.
      if (command !== 'COMMIT') {
        throw new TenantTxAbortedError('A statement failed: nothing was committed', {
          cause: session.failure,
        });
      }
      return result;
    } finally {
      this.#connections.release(client, reusable);
    }
  }

  close(): Promise<void> {
    return this.#connections.end();
  }
}

/**
 * Opens the pool and checks, on connections made the way the application's are: PostgreSQL 18, a
 * role that cannot get around row-level security, no tenant already set, and no session setting
 * passing from one client to another. If one fails there is no `Db`. No check can be left out, and
 * the role is checked again on every new connection and after every `recheckIntervalMs`.
 *
 * @throws DbConfigError, AllowedRoleSettingsError, DbCheckError
 */
export async function createDb(config: DbConfig): Promise<Db> {
  const connections = new Connections(checkedConfig(config));
  try {
    await connections.start();
  } catch (error) {
    await connections.end();
    throw error;
  }
  const db = new TenantDb(connections);
  registerDb(db);
  return db;
}
