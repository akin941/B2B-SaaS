/** What must be true of the server, the role and the way there before a tenant's data is read. */
import { randomUUID } from 'node:crypto';
import {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  RuntimeRoleError,
  TENANT_OPENER,
  USER_OPENER,
  type RoleViolation,
} from '../role-assert.ts';

export type DbCheck =
  /** No connection could be opened, or it was lost. */
  | 'connection'
  /** Older than PostgreSQL 18. */
  | 'server-version'
  /** A connection comes with a tenant, an actor or a user already set. */
  | 'tenant-setting'
  /** The role could get around row-level security. `cause` is the `RuntimeRoleError`. */
  | 'role'
  /** A setting of one client's session is visible to another, or that could not be ruled out. */
  | 'session-isolation'
  /** The database did not open a transaction for whom it was asked to. */
  | 'opener'
  /** The permission catalogue could not be read at once: a table of it is locked. */
  | 'catalogue';

/**
 * A check failed: at start-up there is no `Db`, later no transaction. The message holds no secret,
 * host or connection string.
 */
export class DbCheckError extends Error {
  override readonly name = 'DbCheckError';
  readonly check: DbCheck;

  constructor(check: DbCheck, detail: string, cause?: RuntimeRoleError) {
    super(`Database check "${check}" failed: ${detail}`, cause && { cause });
    this.check = check;
  }
}

/** The part of a `pg` client the checks need. */
export interface CheckClient {
  query(text: string, values: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Only the code: a driver's message names the host, and a server's may quote values. */
export function connectionFailure(error: unknown): DbCheckError {
  const code = (error as { code?: unknown } | null)?.code;
  const known = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code);
  return new DbCheckError('connection', known ? code : 'the connection failed or timed out');
}

const MIN_VERSION = 180_000;

const STATE = `SELECT pg_catalog.current_setting('server_version_num')::int AS version,
  pg_catalog.current_setting('app.tenant_id', true) AS tenant,
  pg_catalog.current_setting('app.actor_id', true) AS actor,
  pg_catalog.current_setting('app.user_id', true) AS person`;

/** The roles whose privileges the bootstrap file resets, PUBLIC among them. */
const RESET = ['app_runtime', 'app_auth', 'PUBLIC'];
/** Who the file gives each opener to, and nobody else. */
const HOLDERS: Readonly<Record<string, string>> = {
  [TENANT_OPENER]: 'app_runtime',
  [USER_OPENER]: 'app_auth',
};

/** Running the bootstrap file again cures this one. Tested case by case: say no more than it does. */
function curedByBootstrap({ property, role, detail }: RoleViolation): boolean {
  switch (property) {
    case 'schema-owner':
      return true;
    case 'set-config-function':
    case 'sql-text-function':
    case 'settings-update':
      return RESET.includes(role);
    // The file takes these from app_queue too, and gives it back what the queue uses.
    case 'temporary-in-database':
    case 'restricted-function':
      return RESET.includes(role) || role === 'app_queue';
    case 'missing-function':
    case 'function-grant-option':
      return detail !== undefined && HOLDERS[detail] === role;
    // The other role's opener.
    case 'application-function':
      return (
        RESET.includes(role) &&
        Object.keys(HOLDERS).some((f) => f === detail && HOLDERS[f] !== role)
      );
    case 'shared-function':
      return Object.keys(HOLDERS).some((f) => RESET.some((to) => detail === `${f} to ${to}`));
    case 'shared-set-config':
      return RESET.some((other) => detail?.endsWith(` to ${other}`));
    default:
      return false;
  }
}

/** Tables and policies are the migrations': the bootstrap file does not touch them. */
const TABLE_DRIFT: readonly RoleViolation['property'][] = [
  'rls-disabled',
  'rls-not-forced',
  'open-policy',
];

/** A database made before the bootstrap file was changed, or without it, or changed by hand. */
const remedy = ({ violations }: RuntimeRoleError): string =>
  violations.some(({ property }) => TABLE_DRIFT.includes(property))
    ? '. Apply the missing migrations, or restore the tables and policies to what the migrations ' +
      'state: database.sql does not repair tables and policies.'
    : violations.every(curedByBootstrap)
      ? '. Apply infra/compose/initdb/per-database/database.sql to this database as a superuser, ' +
        'with `psql --single-transaction --set ON_ERROR_STOP=1 --file <file>`, or run `pnpm db:reset` for a local one.'
      : '';

/**
 * The server ends the check itself, before we give up on the connection (connections.ts), so that
 * no backend is left behind: neither one that waits nor, where our side has gone silent, an open
 * transaction.
 */
const BEGIN = `BEGIN;
  SET LOCAL lock_timeout = 2000;
  SET LOCAL statement_timeout = 4000;
  SET LOCAL idle_in_transaction_session_timeout = 5000`;

/** How many messages `checkConnection` sends: BEGIN, the state, the role, ROLLBACK. */
export const CHECK_MESSAGES = 4;

/**
 * In a short transaction of its own, on a connection that is about to be used. A check that cannot
 * be finished, whatever the reason, is a failed one, also where the connection passed it before.
 */
export async function checkConnection(
  client: CheckClient,
  allowedRoleSettings: readonly string[],
  functions: readonly string[],
  openPolicies: readonly string[],
): Promise<void> {
  try {
    await client.query(BEGIN, []);
    const { rows } = await client.query(STATE, []);
    const [state] = rows as {
      version: number;
      tenant: string | null;
      actor: string | null;
      person: string | null;
    }[];
    if (!state || !(state.version >= MIN_VERSION)) {
      throw new DbCheckError('server-version', 'PostgreSQL 18 or newer is required');
    }
    // A custom setting that was used once in a session reads '' after a reset, not NULL.
    const { tenant, actor, person } = state;
    if (![tenant, actor, person].every((value) => value === null || value === '')) {
      throw new DbCheckError(
        'tenant-setting',
        'a new connection already has a tenant, an actor or a user',
      );
    }
    await assertRuntimeRole(client, allowedRoleSettings, functions, openPolicies);
    await client.query('ROLLBACK', []);
  } catch (error) {
    if (error instanceof RuntimeRoleError) {
      throw new DbCheckError('role', `${error.message}${remedy(error)}`, error);
    }
    if (error instanceof DbCheckError || error instanceof AllowedRoleSettingsError) throw error;
    throw connectionFailure(error);
  }
}

interface Answer {
  rows: unknown[];
}

export interface ProbeClient {
  query(text: string): Promise<Answer | Answer[]>;
  /** The backend the server or the pooler named at login. */
  processID?: number | undefined;
  end(): Promise<void>;
}

/** One message, so one transaction. No application role can call set_config. */
const mark = (value: string) =>
  `BEGIN; SET app.start_up_probe = '${value}'; SELECT pg_catalog.pg_backend_pid() AS pid; COMMIT`;
const LOOK = `SELECT pg_catalog.pg_backend_pid() AS pid,
  pg_catalog.current_setting('app.start_up_probe', true) AS value`;
const ROUNDS = 50;
const DIRECT_ROUNDS = 3;

/**
 * One client sets something for its session, on purpose, and another looks for it. That says
 * something only once both were served by one server connection. Without a pooler they never are:
 * then each must keep the very connection it was given at login. If neither shows, the check
 * fails; that is also the answer for a pooler that is not in transaction mode.
 */
export async function probeSessionIsolation(connect: () => Promise<ProbeClient>): Promise<void> {
  const clients: ProbeClient[] = [];
  const ask = async (client: ProbeClient, text: string) => {
    // The driver gives one result for each statement of a message.
    const answers = [await client.query(text)].flat();
    const [row] = answers.flatMap(({ rows }) => rows) as { pid: number; value: string | null }[];
    if (!row) throw new Error('no row');
    return row;
  };
  try {
    const first = await connect();
    clients.push(first);
    const second = await connect();
    clients.push(second);
    let direct = true;
    for (let round = 1; round <= ROUNDS; round++) {
      const left = await ask(first, mark(randomUUID()));
      const found = await ask(second, LOOK);
      if (found.value !== null && found.value !== '') {
        throw new DbCheckError(
          'session-isolation',
          'a session setting of one client is visible to another: the pooler does not reset its connections',
        );
      }
      if (left.pid === found.pid) return;
      direct &&= left.pid === first.processID && found.pid === second.processID;
      if (direct && round >= DIRECT_ROUNDS) return;
    }
    throw new DbCheckError(
      'session-isolation',
      `no server connection served two clients in ${String(ROUNDS)} rounds: nothing was proven`,
    );
  } catch (error) {
    if (error instanceof DbCheckError) throw error;
    throw connectionFailure(error);
  } finally {
    await Promise.all(clients.map((client) => client.end().catch(() => undefined)));
  }
}
