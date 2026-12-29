/**
 * The path the product uses, as an executor of the leak gate: `withTenantTx` of a `Db` made by
 * `createDb`. The raw executor (behaviour-database.ts) stays for what `withTenantTx` refuses to
 * do: no context, a wrong one, `COPY` and `TRUNCATE`.
 */
import { Secret } from '@aibos/config';
import { newId, UserId } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import {
  createAuthDb,
  createDb,
  issueTenantContext,
  type AuthDb,
  type AuthTx,
} from '@aibos/db/bootstrap';
import { localConnection } from '@aibos/db/test-support';
import { sql } from 'kysely';
import type { RunAs, RunWith } from '../../src/leak-gate/bench.ts';
import type { Tx } from '../../src/leak-gate/rows.ts';

interface Target {
  via: 'direct' | 'pooler';
  poolSize?: number;
}

function configFor(role: 'app_runtime' | 'app_auth', database: string, target: Target) {
  const { via, poolSize = 2 } = target;
  const connection = localConnection({ role, database, via });
  const { host = '', port = 0, user = '', password } = connection;
  return { host, port, database, user, password: new Secret(password as string), poolSize };
}

export const openDb = (database: string, target: Target): Promise<Db> =>
  createDb(configFor('app_runtime', database, target));

/** The same as `app_auth`: `withUserTx` of `createAuthDb`. */
export const openAuthDb = (database: string, target: Target): Promise<AuthDb> =>
  createAuthDb(configFor('app_auth', database, target));

/** The suite's statements as Kysely builds them: `$n` becomes a parameter of the `sql` tag. */
const asTx = (tx: TenantTx | AuthTx): Tx => ({
  async query(text, values = []) {
    const parts = text.split(/\$(\d+)/);
    const fragments = parts.filter((_, i) => i % 2 === 0);
    const used = parts.filter((_, i) => i % 2 === 1).map((n) => values[Number(n) - 1]);
    const template = Object.assign(fragments, { raw: fragments });
    const result = await sql<Record<string, unknown>>(template, ...used).execute(tx);
    const { rows, numAffectedRows } = result;
    return {
      rows,
      rowCount: numAffectedRows === undefined ? rows.length : Number(numAffectedRows),
    };
  },
});

export const throughWithTenantTx =
  (db: Db): RunAs =>
  (tenantId, work) => {
    const context = issueTenantContext(db, {
      tenantId,
      actor: { type: 'system', name: 'leak-gate' },
      requestId: newId(),
    });
    return db.withTenantTx(context, (tx) => work(asTx(tx)));
  };

/** A tenant through `withTenantTx`; the settings that are none, which it refuses, through `raw`. */
export const applicationOr =
  (db: Db, raw: RunWith): RunWith =>
  (setting, work) =>
    setting !== null && /^[0-9a-f-]{36}$/.test(setting)
      ? throughWithTenantTx(db)(setting, work)
      : raw(setting, work);

export const throughWithUserTx =
  (db: AuthDb): RunAs =>
  (userId, work) =>
    db.withUserTx(UserId.parse(userId), (tx) => work(asTx(tx)));
