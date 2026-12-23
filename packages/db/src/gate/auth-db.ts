/** Before a tenant is chosen: who is this, and which tenants do they belong to (ADR-0025). */
import { newId, UserId } from '@aibos/contracts';
import { PRE_LOGIN_OPEN_POLICIES, USER_OPENER } from '../role-assert.ts';
import { TenantContextError } from './errors.ts';
import { Runner, type DbConfig, type Kind, type Opening } from './runner.ts';
import type { AuthTx } from './transaction.ts';

/** The database as `app_auth`: another role, pool and secret than the `Db` of the tenants. */
export interface AuthDb {
  /**
   * Runs `fn` in one transaction in which nobody is named: people can be looked up and added, and
   * nobody can be changed; no membership or tenant is visible.
   */
  withAuthTx<T>(fn: (tx: AuthTx) => Promise<T>): Promise<T>;
  /**
   * The same for one person, who can be changed: their status and how they sign in. Their own
   * memberships and the tenants of these can be read as well.
   * `userId` comes from an authenticated session or a lookup just made, never from a request body.
   */
  withUserTx<T>(userId: UserId, fn: (tx: AuthTx) => Promise<T>): Promise<T>;
  /** As `Db.ping`: both pools of a process have to be ready. */
  ping(): Promise<void>;
  /** As `Db.close`. */
  close(): Promise<void>;
}

/** The schema `auth` does not exist yet: the task that creates it (A1-03) adds it here. */
const SEARCH_PATH = 'pg_catalog, app, pg_temp';

const STATE = `coalesce(pg_catalog.current_setting('app.user_id', true), '') AS person,
  pg_catalog.current_setting('search_path') AS path`;

const NOBODY: Opening = { text: `SELECT ${STATE}`, values: [], expected: { person: '' } };

/** The function refuses a second call; nothing else app_auth can run in a SELECT sets the user. */
const forUser = (userId: string): Opening => ({
  text: `SELECT app.open_user_transaction($1::pg_catalog.uuid), ${STATE}`,
  values: [userId],
  expected: { person: userId },
});

const kind = (): Kind => ({
  functions: [USER_OPENER],
  openPolicies: PRE_LOGIN_OPEN_POLICIES,
  searchPath: SEARCH_PATH,
  poolSize: 3,
  trial: forUser(newId()),
});

class PreLoginDb implements AuthDb {
  readonly #runner: Runner;

  constructor(runner: Runner) {
    this.#runner = runner;
    Object.freeze(this);
  }

  async withAuthTx<T>(fn: (tx: AuthTx) => Promise<T>): Promise<T> {
    return this.#runner.run(NOBODY, fn);
  }

  async withUserTx<T>(userId: UserId, fn: (tx: AuthTx) => Promise<T>): Promise<T> {
    // A type is no check: without it a wrong value would be a message of the server.
    const parsed = UserId.safeParse(userId);
    if (!parsed.success) throw new TenantContextError('Not a user id');
    return this.#runner.run(forUser(parsed.data), fn);
  }

  async ping(): Promise<void> {
    await this.#runner.ping();
  }

  async close(): Promise<void> {
    await this.#runner.close();
  }
}

/**
 * `createDb` for the pre-login role: the same checks, limits and rules, and the trial transaction
 * is opened for a person that does not exist. `config` names `app_auth` and has its own secret. The
 * two roles cannot be one: each must execute its own opener and may execute no other function.
 *
 * @throws as `createDb`
 */
export async function createAuthDb(config: DbConfig): Promise<AuthDb> {
  return new PreLoginDb(await Runner.start(config, kind()));
}
