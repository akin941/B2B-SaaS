/**
 * `publishEvent` writes what the library would write. It is our own statement (packages/db runs
 * nothing that Kysely has not built), so an upgrade of the library has to be held against it: this
 * test fails for another version, and for a column that comes out differently.
 */
import type { Db } from '@aibos/db';
import { createDb, createQueueDatabase, type QueueDatabase } from '@aibos/db/bootstrap';
import { buildTwoTenantFixture } from '@aibos/testing';
import { newId } from '@aibos/contracts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishEvent } from '../src/index.ts';
import { LIBRARY } from '../src/worker/library.ts';
import {
  configFor,
  contextOf,
  makeQueue,
  Noted,
  openDatabase,
  people,
  type TestDatabase,
} from './support/world.ts';

const { acme, member } = people(buildTwoTenantFixture());
let database: TestDatabase;
let db: Db;
let queue: QueueDatabase;
let boss: PgBoss;

beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, 'sample.standard');
  // Every setting other than its default, so that one we forget to copy shows.
  await database.owner.query(
    `SELECT pgboss.create_queue('sample.unusual', '{"policy": "short", "retryLimit": 3,
       "retryDelay": 7, "retryBackoff": true, "retryDelayMax": 77, "expireInSeconds": 333,
       "retentionSeconds": 4444, "deleteAfterSeconds": 5555, "heartbeatSeconds": 66,
       "deadLetter": "dead_letter"}');
     SELECT pgboss.create_queue('sample.plain', '{"policy": "standard"}');
     INSERT INTO pgboss.subscription (event, name)
       VALUES ('sample.node.noted', 'sample.unusual'), ('sample.node.noted', 'sample.plain')`,
  );
  db = await createDb(configFor(database.name, 'app_runtime'));
  queue = await createQueueDatabase(configFor(database.name, 'app_queue'));
  boss = new PgBoss({
    db: { executeSql: (text, values) => queue.executeSql(text, values) },
    ...LIBRARY,
    supervise: false,
  });
  await boss.start();
});
afterAll(async () => {
  await boss.stop();
  await Promise.all([db.close(), queue.close()]);
  await database.drop();
});

/** Times as seconds after the job was made: two jobs are never made at the same moment. */
const ROWS = `
  SELECT j.name, (to_jsonb(j) - 'created_on' - 'start_after' - 'keep_until') ||
         jsonb_build_object('start_after', extract(epoch FROM j.start_after - j.created_on),
                            'keep_until', extract(epoch FROM j.keep_until - j.created_on),
                            'is_new', j.created_on > now() - interval '1 minute') AS job
  FROM pgboss.job j ORDER BY j.name`;

async function take(): Promise<Map<string, Record<string, unknown>>> {
  const { rows } = await database.admin.query<{ name: string; job: Record<string, unknown> }>(ROWS);
  await database.admin.query('DELETE FROM pgboss.job');
  return new Map(rows.map(({ name, job }) => [name, job]));
}

it('is written for this version of the library', () => {
  const manifest = resolve(import.meta.dirname, '../node_modules/pg-boss/package.json');
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string };
  // On an upgrade: read the new insert, bring src/publish.ts in line, then change this.
  expect(version).toBe('12.43.0');
});

it('writes the same rows as the publish of the library, column by column', async () => {
  const ctx = contextOf(db, acme, member);
  const nodeId = newId();
  const id = await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId }));
  const ours = await take();
  const data = ours.get('sample.standard')?.['data'];
  expect(data).toMatchObject({ eventId: id, payload: { nodeId } });

  await boss.publish(Noted.type, data as object, { id });
  const theirs = await take();

  expect([...ours.keys()]).toEqual(['sample.plain', 'sample.standard', 'sample.unusual']);
  expect([...ours]).toEqual([...theirs]);
  // Every column of the table was compared, and the settings are the queue's.
  const columns = await database.admin.query(
    `SELECT attname FROM pg_attribute
     WHERE attrelid = 'pgboss.job'::regclass AND attnum > 0 AND NOT attisdropped`,
  );
  const compared = Object.keys(ours.get('sample.unusual') ?? {});
  // `created_on` became `is_new`.
  expect(compared).toHaveLength(columns.rows.length);
  expect(ours.get('sample.unusual')).toMatchObject({
    ...{ retry_limit: 3, retry_delay: 7, retry_backoff: true, retry_delay_max: 77 },
    ...{ expire_seconds: 333, deletion_seconds: 5555, heartbeat_seconds: 66, keep_until: 4444 },
    ...{ policy: 'short', dead_letter: 'dead_letter', state: 'created', is_new: true },
  });
});

describe('what app_runtime holds in the queue', () => {
  interface Grant {
    table: string;
    privilege: string;
    column: string;
  }
  const grants = async () =>
    (
      await database.admin.query<Grant>(
        `SELECT c.relname AS table, p.name AS privilege, a.attname AS column
         FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
         CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(name)
         WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
           AND a.attnum > 0 AND NOT a.attisdropped
           AND has_column_privilege('app_runtime', c.oid, a.attnum, p.name)
         ORDER BY 1, 2, a.attnum`,
      )
    ).rows;
  const publish = async () => {
    // A queue of the policy `short` takes one job at a time.
    await database.admin.query('DELETE FROM pgboss.job');
    const ctx = contextOf(db, acme, member);
    await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Noted, { nodeId: newId() }));
  };

  it('is needed, column by column: without any one of them nothing is published', async () => {
    const held = await grants();
    const listed = Map.groupBy(held, ({ table, privilege }) => `${privilege} ${table}`);
    console.log([...listed].map(([key, of]) => `${key}(${of.map((g) => g.column).join(', ')})`));
    expect([...listed.keys()]).toEqual([
      'INSERT job_common',
      'SELECT queue',
      'SELECT subscription',
    ]);
    await expect(publish()).resolves.toBeUndefined();
    for (const { table, privilege, column } of held) {
      const what = `${privilege} (${column}) ON pgboss.${table}`;
      await database.admin.query(`REVOKE ${what} FROM app_runtime`);
      await expect(publish(), what).rejects.toMatchObject({ code: '42501' });
      await database.admin.query(`SET ROLE app_owner; GRANT ${what} TO app_runtime; RESET ROLE`);
    }
    await expect(publish()).resolves.toBeUndefined();
    expect(await grants()).toEqual(held);
  });
});
