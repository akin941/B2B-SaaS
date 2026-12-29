/**
 * Row-level security must not cost the index: lookups and lists of every tenant table are planned
 * through an index that starts with `tenant_id`. The shape of the plan is the gate, not the time.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPolicyBehaviour } from '../../src/leak-gate/behaviour.ts';
import { keyColumns, quote, tableName, tableSql } from '../../src/leak-gate/bench.ts';
import type { TableRef } from '../../src/leak-gate/catalog.ts';
import { checkPlans, type PlanResult } from '../../src/leak-gate/plans.ts';
import { createTemplate, openCopy, type Copy } from './behaviour-database.ts';

const ROWS = 20_000;
const sample = (name: string): TableRef => ({
  ...{ schema: 'app', name, tenantColumn: 'tenant_id', auth: [] },
});
const SAMPLE = sample('leak_sample');
const CHILD = sample('leak_sample_child');

let template: ScratchDb;
let copy: Copy;

beforeAll(async () => {
  template = await createTemplate();
  copy = await openCopy(template);
  // As the superuser, whom no policy holds back: rows of two tenants in one statement.
  await copy.superuser.query(`
    INSERT INTO app.leak_sample (tenant_id, id, code)
      SELECT t::uuid, gen_random_uuid(), 'code-' || n
      FROM unnest(ARRAY['${copy.tenants[0]}', '${copy.tenants[1]}']) t,
           generate_series(1, ${String(ROWS)}) n;
    INSERT INTO app.leak_sample_child (tenant_id, id, parent_id)
      SELECT tenant_id, gen_random_uuid(), id FROM app.leak_sample;
    ANALYZE app.leak_sample, app.leak_sample_child`);
});

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

/** The key of some row of A. */
async function anyKey(target: Copy, table: TableRef): Promise<Record<string, unknown>> {
  const { runAs, tenants } = await target.options();
  return runAs(tenants[0], async (tx) => {
    const columns = (await keyColumns(tx, table)).map(quote).join(', ');
    const { rows } = await tx.query(`SELECT ${columns} FROM ${tableSql(table)} LIMIT 1`);
    const [row] = rows;
    if (!row) throw new Error(`no row in ${tableName(table)}`);
    return row;
  });
}

/** `forced`: no sequential scan where the planner has a choice, for a table with few rows. */
async function plans(
  target: Copy,
  table: TableRef,
  key: Record<string, unknown>,
  { forced = false } = {},
): Promise<PlanResult[]> {
  const { runAs, tenants } = await target.options();
  return runAs(tenants[0], async (tx) => {
    if (forced) await tx.query('SET LOCAL enable_seqscan = off');
    return checkPlans(tx, table, key);
  });
}

const problems = (results: PlanResult[]) =>
  results.map(({ query, problem }) => `${query}: ${problem ?? 'ok'}`);

const GOOD = ['lookup: ok', 'list: ok'];

describe('the plan of a lookup and of a list', () => {
  it.each([SAMPLE, CHILD])(
    `uses a tenant index with ${String(ROWS)} rows per tenant: $name`,
    async (table) => {
      const results = await plans(copy, table, await anyKey(copy, table));
      console.log(tableName(table), JSON.stringify(results.map(({ plan }) => plan)));
      expect(problems(results)).toEqual(GOOD);
    },
  );

  // Tables with few rows would be read whole whatever their indexes, hence `forced`.
  it('can use a tenant index in every tenant table of the catalog', async () => {
    const other = await openCopy(template);
    try {
      const options = await other.options();
      // Leaves rows in every table.
      expect((await runPolicyBehaviour(options)).findings).toEqual([]);
      expect(options.tables.length).toBeGreaterThan(0);
      for (const table of options.tables) {
        const results = await plans(other, table, await anyKey(other, table), { forced: true });
        expect(problems(results), tableName(table)).toEqual(GOOD);
      }
    } finally {
      await other.dispose();
    }
  });

  // One after the other on the same rows; the last ones leave the table without its constraints.
  it('is reported when the policy or the indexes keep it from a tenant index', async () => {
    const key = await anyKey(copy, SAMPLE);
    const run = async (sql: string, forced = false) => {
      await copy.owner.query(sql);
      const results = await plans(copy, SAMPLE, key, { forced });
      console.log(sql, JSON.stringify(results.map(({ plan }) => plan)));
      return problems(results);
    };
    const policy = (condition: string) =>
      `ALTER POLICY tenant_isolation ON app.leak_sample USING (${condition})`;

    const cast = policy(`tenant_id::text = (SELECT current_setting('app.tenant_id', true))`);
    for (const problem of await run(cast)) expect(problem).not.toMatch(/: ok$/);
    const setting = `nullif(current_setting('app.tenant_id', true), '')::uuid`;
    expect(await run(policy(`tenant_id = (SELECT ${setting})`))).toEqual(GOOD);

    const withoutIndexes = `
      ALTER TABLE app.leak_sample_child DROP CONSTRAINT leak_sample_child_parent_fkey;
      ALTER TABLE app.leak_sample DROP CONSTRAINT leak_sample_pkey,
                                  DROP CONSTRAINT leak_sample_code_key`;
    const scans = ['lookup: sequential scan', 'list: sequential scan'];
    expect(await run(withoutIndexes)).toEqual(scans);
    // The forced variant must not hide it either.
    expect(await run('SELECT 1', true)).toEqual(scans);
    expect(await run('CREATE INDEX by_id ON app.leak_sample (id)')).toEqual([
      'lookup: index by_id does not start with tenant_id',
      'list: index by_id does not start with tenant_id',
    ]);
  });
});
