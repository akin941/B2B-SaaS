// What makes two processes really overlap: a lock held by a third connection, a wait until the
// others are seen waiting for it, and a `Db` that stops before one of its transactions.
import type { Db } from '@aibos/db';
import { createGate, type Gate } from '@aibos/testing';
import { expect } from 'vitest';
import { databasesOf, type PocWorld } from '../../src/world.ts';

export interface Holder {
  query(text: string, values?: unknown[]): Promise<unknown>;
  /** Resolves once `count` other backends of the database wait for a lock. */
  waiting(count: number): Promise<void>;
  /** Cancels the statement of the backend that waits for a lock and runs a query like `like`. */
  cancelWaiting(like: string): Promise<void>;
  /** Commits what was done, which releases the locks. */
  release(): Promise<void>;
}

/** A third connection with an open transaction. */
export async function holder(world: PocWorld): Promise<Holder> {
  const { current } = databasesOf(world);
  const client = await current.connect('superuser');
  const watcher = await current.connect('superuser');
  await client.query('BEGIN');
  const WAITING = `FROM pg_catalog.pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  let open = true;
  return {
    query: (text, values) => client.query(text, values),
    async waiting(count) {
      await expect
        .poll(
          async () => {
            const { rows } = await watcher.query<{ n: number }>(
              `SELECT count(*)::int AS n ${WAITING}`,
            );
            return rows[0]?.n;
          },
          { timeout: 20_000, interval: 20 },
        )
        .toBe(count);
    },
    async cancelWaiting(like) {
      const { rows } = await watcher.query(
        `SELECT pg_catalog.pg_cancel_backend(pid) ${WAITING} AND query LIKE $1`,
        [like],
      );
      expect(rows).toHaveLength(1);
    },
    async release() {
      if (!open) return;
      open = false;
      await client.query('COMMIT');
      await Promise.all([client.end(), watcher.end()]);
    },
  };
}

/** `db`, but its `n`-th transaction starts only when `resume` opens; `reached` opens before. */
export function pausedBefore(db: Db, n: number): { db: Db; reached: Gate; resume: Gate } {
  const reached = createGate();
  const resume = createGate();
  let count = 0;
  return {
    reached,
    resume,
    db: {
      async withTenantTx(context, work) {
        count += 1;
        if (count === n) {
          reached.release();
          await resume.wait();
        }
        return db.withTenantTx(context, work);
      },
      ping: () => db.ping(),
      close: () => db.close(),
    },
  };
}
