/**
 * A worker that is to be killed: `worker-process.ts <database> <consumer> <where>`. It says when it
 * has got there on standard output and goes no further.
 */
import type { QueueDatabase } from '@aibos/db/bootstrap';
import { sql } from 'kysely';
import { defineConsumer } from '../../src/index.ts';
import { addEffect, Noted, openPools, runWorker } from './world.ts';

const [database = '', name = '', where = ''] = process.argv.slice(2);

const reached = async (): Promise<never> => {
  process.stdout.write('reached\n');
  return new Promise(() => undefined);
};

const { db, queue } = await openPools(database);
/** The effect is committed, and the queue is about to be told. */
const beforeSettling: QueueDatabase = {
  executeSql: (text, values) =>
    /SET completed_on = pgboss\.job_now\(\),\s+state = 'completed'/.test(text)
      ? reached()
      : queue.executeSql(text, values),
  close: () => queue.close(),
};

const consumer = defineConsumer({
  name,
  event: Noted,
  handle: async (tx, ctx, { nodeId }) => {
    await addEffect(tx, ctx, nodeId);
    // Written, and not committed. It keeps its transaction alive until it is killed.
    if (where === 'in-the-handler') {
      process.stdout.write('reached\n');
      for (;;) await sql`SELECT pg_sleep(0.2)`.execute(tx);
    }
  },
});
await runWorker({ db, queue: where === 'before-settling' ? beforeSettling : queue }, [consumer]);
