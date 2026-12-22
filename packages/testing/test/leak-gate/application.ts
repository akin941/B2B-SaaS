/**
 * The path the product uses, as an executor of the leak gate: `withTenantTx` of a `Db` made by
 * `createDb`. The raw executor (behaviour-database.ts) stays for what `withTenantTx` refuses to
 * do: no context, a wrong one, `COPY` and `TRUNCATE`.
 */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { localConnection } from '@aibos/db/test-support';
import { sql } from 'kysely';
import type { RunAs, RunWith } from '../../src/leak-gate/bench.ts';
import type { Tx } from '../../src/leak-gate/rows.ts';

export function openDb(
  database: string,
  { via, poolSize = 2 }: { via: 'direct' | 'pooler'; poolSize?: number },
): Promise<Db> {
  const {
    host = '',
    port = 0,
    user = '',
    password,
  } = localConnection({ role: 'app_runtime', database, via });
  const secret = new Secret(password as string);
  return createDb({ host, port, database, user, password: secret, poolSize });
}

/** The suite's statements as Kysely builds them: `$n` becomes a parameter of the `sql` tag. */
const asTx = (tx: TenantTx): Tx => ({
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
