/**
 * The schema of the job library: made by our migration, never by the library, and open to each role
 * exactly as far as it needs.
 */
import { createQueueDatabase, type QueueDatabase } from '@aibos/db/bootstrap';
import { createScratchDatabase } from '@aibos/db/test-support';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getConstructionPlans, PgBoss, type JobWithMetadata } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIBRARY } from '../src/worker/library.ts';
import { constructionPlan } from './construction-plan.ts';
import { configFor, openDatabase, until, type Client, type TestDatabase } from './support/world.ts';

let database: TestDatabase;
let queue: QueueDatabase;

beforeAll(async () => {
  database = await openDatabase();
  queue = await createQueueDatabase(configFor(database.name, 'app_queue'));
  await database.owner.query(
    `SELECT pgboss.create_queue('try', '{"policy": "standard", "deadLetter": "dead_letter",
       "retryLimit": 1, "retryDelay": 60}')`,
  );
});
afterAll(async () => {
  await queue.close();
  await database.drop();
});

const bossOn = (executeSql: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>) =>
  new PgBoss({ ...LIBRARY, db: { executeSql }, superviseIntervalSeconds: 3600 });

describe('the tables', () => {
  it('are what the installed version prints, less what the plan leaves out by name', () => {
    const file = '../migrations/20261226100000_pgboss_schema.sql';
    const migration = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    const [, tables] = migration.split('CREATE SCHEMA pgboss;\n\n');
    expect(tables?.trimEnd()).toBe(constructionPlan());
  });

  it('have the version and the shape the library expects, by its own check', async () => {
    const boss = bossOn((text, values) => database.admin.query(text, values));
    const manifest = resolve(import.meta.dirname, '../node_modules/pg-boss/package.json');
    const { pgboss } = JSON.parse(readFileSync(manifest, 'utf8')) as { pgboss: { schema: number } };
    expect(await boss.schemaVersion()).toBe(pgboss.schema);
    expect((await boss.detectSchemaDrift()).ok).toBe(true);
    // The check can fail.
    await database.admin.query('BEGIN; DROP INDEX pgboss.job_common_i11');
    expect((await boss.detectSchemaDrift()).ok).toBe(false);
    await database.admin.query('ROLLBACK');
  });

  /**
   * Every column with its type and default, constraint, index, function and enumeration. The check
   * of the library leaves the defaults of the job tables out.
   */
  const SHAPE = `
    WITH tables AS (
      SELECT oid, oid::regclass::text AS name FROM pg_class
      WHERE relnamespace = 'pgboss'::regnamespace AND relkind IN ('r', 'p')
        -- Partitions by day, which the library makes for a feature that is off.
        AND relname !~ '^queue_stats_[0-9]{8}$'
    )
    SELECT format('%s.%s %s%s default %s', t.name, a.attname, format_type(a.atttypid, a.atttypmod),
                  CASE WHEN a.attnotnull THEN ' not null' END,
                  coalesce(pg_get_expr(d.adbin, d.adrelid), 'none')) AS fact
    FROM tables t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    UNION ALL SELECT format('%s %s %s', t.name, c.conname, pg_get_constraintdef(c.oid))
      FROM tables t JOIN pg_constraint c ON c.conrelid = t.oid
    UNION ALL SELECT format('%s valid %s', pg_get_indexdef(i.indexrelid), i.indisvalid)
      FROM tables t JOIN pg_index i ON i.indrelid = t.oid
    UNION ALL SELECT format('%s part of %s %s', t.name, i.inhparent::regclass,
                            pg_get_expr(c.relpartbound, c.oid))
      FROM tables t JOIN pg_inherits i ON i.inhrelid = t.oid JOIN pg_class c ON c.oid = t.oid
    UNION ALL SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = 'pgboss'::regnamespace
    UNION ALL SELECT format('%s %s %s', enumtypid::regtype, enumsortorder, enumlabel)
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typnamespace = 'pgboss'::regnamespace
    ORDER BY 1`;
  const shape = async (client: Client) =>
    (await client.query<{ fact: string }>(SHAPE)).rows.map(({ fact }) =>
      // The migration has no blanks at the end of a line.
      fact.replace(/[ \t]+$/gm, ''),
    );
  let expected: string[];
  beforeAll(async () => {
    const fresh = await createScratchDatabase();
    try {
      const owner = await fresh.connect('app_owner');
      await owner.query(getConstructionPlans('pgboss'));
      expected = await shape(owner);
      await owner.end();
    } finally {
      await fresh.drop();
    }
  });

  it('are in every column, default, constraint, index and function what the library makes', async () => {
    expect(expected.length).toBeGreaterThan(200);
    expect(await shape(database.admin)).toEqual(expected);
  });

  // Each can stop or reorder the queue without a grant or a policy having changed.
  it.each([
    ['a missing index', 'DROP INDEX pgboss.job_common_i11'],
    ['another priority by default', 'ALTER TABLE pgboss.job_common ALTER priority SET DEFAULT 5'],
    ['no priority by default', 'ALTER TABLE pgboss.job_common ALTER priority DROP DEFAULT'],
    [
      'a later start by default',
      "ALTER TABLE pgboss.job_common ALTER start_after SET DEFAULT now() + interval '1 day'",
    ],
    [
      'another state by default',
      "ALTER TABLE pgboss.job_common ALTER state SET DEFAULT 'completed'",
    ],
    ['jobs that wait by default', 'ALTER TABLE pgboss.job_common ALTER blocked SET DEFAULT true'],
    ['another default in the parent', 'ALTER TABLE ONLY pgboss.job ALTER priority SET DEFAULT 5'],
    [
      'a default where there is none',
      "ALTER TABLE pgboss.job_common ALTER singleton_key SET DEFAULT 'x'",
    ],
    ['a constraint gone', 'ALTER TABLE pgboss.job_common DROP CONSTRAINT dlq_fkey'],
  ])('and would not be with %s', async (_, change) => {
    await database.admin.query('BEGIN');
    try {
      await database.admin.query(change);
      expect(await shape(database.admin)).not.toEqual(expected);
    } finally {
      await database.admin.query('ROLLBACK');
    }
    expect(await shape(database.admin)).toEqual(expected);
  });

  it('have no partition named after a day', async () => {
    const { rows } = await database.admin.query(
      `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relkind = 'r'`,
    );
    expect(rows).toEqual([{ relname: 'job_common' }]);
  });
});

describe('the library with an older schema', () => {
  it('refuses to start and changes nothing', async () => {
    await database.admin.query('UPDATE pgboss.version SET version = version - 1');
    const boss = bossOn((text, values) => queue.executeSql(text, values));
    await expect(boss.start()).rejects.toThrow('requires migrations');
    await boss.stop();
    const { rows } = await database.admin.query('SELECT version FROM pgboss.version');
    expect(rows).toEqual([{ version: 48 }]);
    await database.admin.query('UPDATE pgboss.version SET version = version + 1');
  });
});

const DENIED = { code: '42501' };

describe('nobody but the owner changes the schema, and app_auth has nothing', () => {
  it.each(['app_runtime', 'app_queue', 'app_auth'] as const)('%s', async (role) => {
    const client = await database.connect(role);
    try {
      for (const statement of [
        'CREATE TABLE pgboss.mine (id int)',
        "CREATE TABLE pgboss.j PARTITION OF pgboss.job FOR VALUES IN ('x')",
        'ALTER TABLE pgboss.job_common ADD COLUMN mine int',
        'DROP TABLE pgboss.job_common',
        'TRUNCATE pgboss.job_common',
        'REINDEX TABLE pgboss.job_common',
        "SELECT pgboss.create_queue('x', '{}')",
        "SELECT pgboss.delete_queue('x')",
        "SELECT pgboss.job_table_run('SELECT 1')",
        "SELECT app.create_event_consumer('a.b', 'a.b.c')",
        "INSERT INTO pgboss.queue (name) VALUES ('x')",
        "INSERT INTO pgboss.subscription (event, name) VALUES ('x', 'try')",
        "UPDATE pgboss.queue SET dead_letter = 'try'",
      ]) {
        await expect(client.query(statement), statement).rejects.toMatchObject(DENIED);
      }
    } finally {
      await client.end();
    }
  });

  it('app_auth can read no table of it', async () => {
    const client = await database.connect('app_auth');
    const { rows } = await database.admin.query<{ name: string }>(
      `SELECT relname AS name FROM pg_class
       WHERE relnamespace = 'pgboss'::regnamespace AND relkind IN ('r', 'p')`,
    );
    expect(rows.length).toBe(11);
    for (const { name } of rows) {
      await expect(client.query(`SELECT FROM pgboss.${name}`)).rejects.toMatchObject(DENIED);
    }
    await client.end();
  });

  it('app_queue reaches no tenant, person or credential, and cannot open a tenant', async () => {
    const client = await database.connect('app_queue');
    for (const statement of [
      'SELECT FROM app.tenant',
      'SELECT FROM app.membership',
      'SELECT FROM app.processed_event',
      'SELECT FROM auth.session',
      `SELECT app.open_tenant_transaction(gen_random_uuid(), 'x')`,
      'SELECT app.open_user_transaction(gen_random_uuid())',
    ]) {
      await expect(client.query(statement), statement).rejects.toMatchObject(DENIED);
    }
    await client.end();
  });
});

describe('what app_queue holds', () => {
  /** A privilege on the whole table is one; one on some columns is one for each of them. */
  const HELD = `
    SELECT p.name || CASE WHEN a.attnum IS NULL THEN '' ELSE ' (' || a.attname || ')' END
           || ' ON pgboss.' || c.relname AS what
    FROM pg_class c
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(name)
    LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND p.name <> 'DELETE'
      AND NOT has_table_privilege('app_queue', c.oid, p.name)
      AND has_column_privilege('app_queue', c.oid, a.attnum, p.name)
    WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relkind IN ('r', 'p')
      AND (a.attnum IS NOT NULL OR has_table_privilege('app_queue', c.oid, p.name))
    ORDER BY c.relname, p.name, a.attnum`;
  const heldNow = async () =>
    (await database.admin.query<{ what: string }>(HELD)).rows.map(({ what }) => what);

  /** Everything the worker makes the library do; what was refused, or nothing. */
  async function refusedStatements(): Promise<string[]> {
    const { admin } = database;
    await admin.query(`
      DELETE FROM pgboss.job;
      UPDATE pgboss.version SET flow_on = NULL;
      UPDATE pgboss.queue SET monitor_claim_on = NULL, monitor_on = NULL, maintain_on = NULL;
      INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, dead_letter)
        SELECT 'try', jsonb_build_object('kind', kind), 1, 60, 'dead_letter'
        FROM unnest(ARRAY['completed', 'failed', 'deadletter']) kind;
      -- One whose worker died, and one that was done long ago.
      INSERT INTO pgboss.job (name, data, state, started_on, expire_seconds, retry_limit, retry_count,
                              dead_letter)
        VALUES ('try', '{"kind": "lost"}', 'active', now() - interval '1 hour', 1, 1, 1, 'dead_letter');
      INSERT INTO pgboss.job (name, data, state, completed_on, deletion_seconds)
        VALUES ('try', '{"kind": "old"}', 'completed', now() - interval '1 hour', 1)`);
    const refused: string[] = [];
    const boss = bossOn(async (text, values) => {
      try {
        return await queue.executeSql(text, values);
      } catch (error) {
        refused.push(String((error as { code?: unknown }).code));
        throw error;
      }
    });
    boss.on('error', () => undefined);
    try {
      await boss.start();
      await boss.getSubscriptions('a.b.c');
      await boss.work(
        'try',
        {
          includeMetadata: true,
          perJobResults: true,
          pollingIntervalSeconds: 0.5,
          burstWhenBatchFull: true,
        },
        (jobs: JobWithMetadata<{ kind: 'completed' }>[]) =>
          Promise.resolve(jobs.map(({ id, data }) => ({ id, status: data.kind }))),
      );
      await boss.supervise();
      const open = `SELECT FROM pgboss.job WHERE name = 'try' AND state = 'created'`;
      await until(
        'every job was tried',
        async () => refused.length > 0 || (await admin.query(open)).rows.length === 0,
        5_000,
      );
    } catch (error) {
      if (refused.length === 0) throw error;
    } finally {
      await boss.stop({ timeout: 2_000 });
    }
    return refused;
  }

  const outcome = async () =>
    (
      await database.admin.query(
        `SELECT name || ' ' || (data ->> 'kind') || ' ' || state AS what FROM pgboss.job ORDER BY 1`,
      )
    ).rows.map((row) => (row as { what: string }).what);

  it('suffices for all that the worker lets the library do, and none of it is spare', async () => {
    expect(await refusedStatements()).toEqual([]);
    expect(await outcome()).toEqual([
      ...['dead_letter deadletter created', 'dead_letter lost created'],
      ...[
        'try completed completed',
        'try deadletter failed',
        'try failed retry',
        'try lost failed',
      ],
    ]);
    const held = await heldNow();
    console.log(held);
    const spare: string[] = [];
    for (const what of held) {
      await database.owner.query(`REVOKE ${what} FROM app_queue`);
      const refused = await refusedStatements();
      if (refused.length === 0) spare.push(what);
      else expect(new Set(refused), what).toEqual(new Set(['42501']));
      await database.owner.query(`GRANT ${what} TO app_queue`);
    }
    expect(spare).toEqual([]);
    expect(await heldNow()).toEqual(held);
  }, 120_000);
});
