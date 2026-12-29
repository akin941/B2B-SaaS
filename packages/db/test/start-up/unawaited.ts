/**
 * A process that forgets to await its queries. Run by scripts/ci/__tests__/start-up.db.test.ts,
 * because a test runner has its own idea of an unhandled rejection. The argument says what to do.
 */
import { newId } from '@aibos/contracts';
import { sql } from 'kysely';
import type { TenantTx } from '../../src/index.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { contextOf, newUserId, openAuthDb, openDb, visibleTenants } from '../gate.ts';

const [what = '', name = ''] = process.argv.slice(2);
const db = await openDb({ name } as Parameters<typeof openDb>[0]);
const tenantId = newId();
const ctx = contextOf(db, tenantId);
const insert = sql`INSERT INTO app.leak_sample (tenant_id, id, code)
                   VALUES (${tenantId}, ${newId()}, 'unawaited')`;

/** A service that turns the driver's error into one of its own. */
const service = async (tx: TenantTx, title: string) => {
  try {
    await sql`SELECT 1 / 0`.execute(tx);
  } catch {
    throw new Error(`${title} was translated`);
  }
};
const translated = () =>
  db.withTenantTx(ctx, async (tx) => {
    await insert.execute(tx);
    const first = service(tx, 'first');
    const second = service(tx, 'second');
    if (what === 'translated') {
      await first;
      await second;
    } else {
      // The callback hides the first failure and forgets the second.
      await first.catch(() => undefined);
    }
  });
/** The callback fails by itself while a service still has statements to send. */
const outrun = () =>
  db.withTenantTx(ctx, (tx) => {
    void (async () => {
      try {
        await sql`SELECT pg_sleep(0.05)`.execute(tx);
        await insert.execute(tx);
      } catch {
        // No statement has failed: the transaction was over before this one was sent.
        throw new Error('late was translated');
      }
    })();
    return Promise.reject(new Error('of the callback'));
  });

/** Committed; then the closed handle is used, and something unrelated goes wrong beside it. */
const misused = () =>
  db.withTenantTx(ctx, (tx) => {
    void (async () => {
      await sleep(50);
      try {
        await insert.execute(tx);
      } catch (error) {
        console.log((error as Error).name);
        if (what === 'translated-late') throw new Error('late was translated', { cause: error });
        if (what === 'untranslated-late') throw error;
      }
      throw new Error('a bug of its own');
    })();
    return Promise.resolve();
  });

/** The same mistakes in a transaction of the pre-login role: it shares the listener. */
const preLogin = async () => {
  const people = await openAuthDb({ name } as Parameters<typeof openAuthDb>[0]);
  const failing = () =>
    people.withUserTx(newUserId(), async (tx) => {
      const query = sql`SELECT 1 / 0`.execute(tx);
      void (what === 'pre-login'
        ? query
        : query.catch(() => {
            throw new Error('it was translated');
          }));
      await sleep(100);
    });
  try {
    await failing();
  } finally {
    await people.close();
  }
};

const report = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (error: unknown) =>
      `rejected: ${(error as Error).name}${(error as Error).name === 'Error' ? `: ${(error as Error).message}` : ''}`,
  );

if (process.env['OTHER_LISTENER'] !== undefined) {
  process.on('unhandledRejection', () => {
    console.log('the other listener');
  });
}

if (what === 'translated' || what === 'hidden') {
  console.log(await report(translated()));
} else if (['misused', 'translated-late', 'untranslated-late'].includes(what)) {
  console.log(await report(misused()));
} else if (what.startsWith('pre-login')) {
  console.log(await report(preLogin()));
} else if (what === 'outrun') {
  console.log(await report(outrun()));
} else if (what === 'other') {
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
  console.log(await report(call));
}
await sleep(100);
console.log(`alive, ${String((await db.withTenantTx(ctx, visibleTenants)).length)} row(s)`);
await db.close();
