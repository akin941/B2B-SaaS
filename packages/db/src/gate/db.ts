/** `withTenantTx`: the one way to tenant data. */
import { newId, type TenantContext } from '@aibos/contracts';
import { TENANT_OPENER } from '../role-assert.ts';
import { CATALOGUE } from './catalogue.ts';
import { connectionFailure, DbCheckError } from './checks.ts';
import { actorId, assertIssued, registerDb } from './context.ts';
import type { Db } from './contract.ts';
import { Runner, type DbConfig, type Kind, type Opening } from './runner.ts';
import { openedFor, type TenantTx } from './transaction.ts';

/**
 * Sets the tenant and the actor for this transaction alone. The function refuses a second call, and
 * nothing else that app_runtime can run in a SELECT sets either.
 */
const OPEN = `SELECT app.open_tenant_transaction($1::pg_catalog.uuid, $2::pg_catalog.text),
  pg_catalog.current_setting('app.tenant_id', true) AS tenant,
  pg_catalog.current_setting('app.actor_id', true) AS actor,
  pg_catalog.current_setting('search_path') AS path`;

const opening = (tenant: string, actor: string): Opening => ({
  text: OPEN,
  values: [tenant, actor],
  expected: { tenant, actor },
});

const kind = (): Kind => ({
  functions: [TENANT_OPENER],
  openPolicies: [],
  searchPath: 'pg_catalog, app, pg_temp',
  poolSize: 10,
  trial: opening(newId(), 'system:start-up'),
});

class TenantDb implements Db {
  readonly #runner: Runner;

  constructor(runner: Runner) {
    this.#runner = runner;
    Object.freeze(this);
  }

  async withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    assertIssued(this, ctx);
    return this.#runner.run(opening(ctx.tenantId, actorId(ctx.actor)), (tx) => {
      openedFor(tx, ctx);
      return fn(tx);
    });
  }

  async storedCatalogue(): Promise<Record<'modules' | 'permissions', unknown[]>> {
    try {
      const row = await this.#runner.readUnlocked(CATALOGUE);
      return row as Record<'modules' | 'permissions', unknown[]>;
    } catch (error) {
      if (error instanceof DbCheckError) throw error;
      const { code } = (error ?? {}) as { code?: unknown };
      // No such table: the migrations have not run, and the database holds none of it.
      if (code === '42P01') return { modules: [], permissions: [] };
      // The wait for a lock that was not free: no fault of the network.
      if (code === '55P03') {
        throw new DbCheckError(
          'catalogue',
          'the permission catalogue is locked (55P03), as by a migration that is running: ' +
            'start again when it is done',
        );
      }
      throw connectionFailure(error);
    }
  }

  async ping(): Promise<void> {
    await this.#runner.ping();
  }

  async close(): Promise<void> {
    await this.#runner.close();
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
  const db = new TenantDb(await Runner.start(config, kind()));
  registerDb(db);
  return db;
}

/**
 * What the database holds of the permission catalogue, read through a `Db` of `createDb` before it
 * serves anything. It waits for no table lock.
 *
 * @throws DbCheckError where it cannot be read; `catalogue` where one of the tables is locked
 */
export async function readStoredCatalogue(
  db: Db,
): Promise<Record<'modules' | 'permissions', unknown[]>> {
  if (!(db instanceof TenantDb)) throw new TypeError('Not a Db of createDb');
  return db.storedCatalogue();
}
