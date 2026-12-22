/**
 * A process that forgets to await its queries. Run by scripts/ci/__tests__/start-up.db.test.ts,
 * because a test runner has its own idea of an unhandled rejection. The argument says what to do.
 */
import { newId } from '@aibos/contracts';
import { sql } from 'kysely';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextOf, openDb, visibleTenants } from '../gate.ts';

const [what = '', name = ''] = process.argv.slice(2);
const db = await openDb({ name } as Parameters<typeof openDb>[0]);
const tenantId = newId();
const ctx = contextOf(db, tenantId);
const insert = sql`INSERT INTO app.leak_sample (tenant_id, id, code)
                   VALUES (${tenantId}, ${newId()}, 'unawaited')`;

if (what === 'other') {
  void Promise.reject(new Error('not of the gate'));
} else if (what === 'returned') {
  // The caller forgot the call itself: that is the caller's rejection, not a query's.
  void db.withTenantTx(ctx, (tx) => sql`SELECT 1 / 0`.execute(tx));
} else {
  const call = db.withTenantTx(ctx, async (tx) => {
    await insert.execute(tx);
    void sql`SELECT 1 / 0`.execute(tx);
    // `early` fails while the callback still runs, `late` when it is already over.
    if (what === 'early') await sleep(100);
    return 'done';
  });
  console.log(
    await call.then(
      () => 'resolved',
      (error: unknown) => `rejected: ${(error as Error).name}`,
    ),
  );
}
await sleep(100);
console.log(`alive, ${String((await db.withTenantTx(ctx, visibleTenants)).length)} row(s)`);
await db.close();
