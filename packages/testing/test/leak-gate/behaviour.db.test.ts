/** The behaviour gate: every tenant table of the migrated schema, through the real pooler. */
import { localConnection, type ScratchDb } from '@aibos/db/test-support';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIN_TENANT_TABLES } from '../../src/leak-gate/allowlist.ts';
import { tableName } from '../../src/leak-gate/behaviour.ts';
import { createTemplate, extraRoots, openCopy, type Copy } from './behaviour-database.ts';

const SAMPLES = ['app.leak_sample', 'app.leak_sample_child'];

let template: ScratchDb;
let copy: Copy;

beforeAll(async () => {
  template = await createTemplate(extraRoots());
  copy = await openCopy(template);
});

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

describe('the migrated schema with the sample tables', () => {
  it('has no catalog leak', async () => {
    const { tenantTables, violations } = await copy.audit(MIN_TENANT_TABLES + SAMPLES.length);
    expect(violations).toEqual([]);
    expect(tenantTables.map(tableName)).toEqual(expect.arrayContaining(SAMPLES));
  });

  it('is used through the pooler as the application roles', async () => {
    for (const role of ['app_runtime', 'app_auth'] as const) {
      const client = copy[role === 'app_runtime' ? 'runtime' : 'auth'];
      const { rows } = await client.query('SELECT current_user::text AS role');
      expect(rows).toEqual([{ role }]);
      expect(client.port).toBe(localConnection({ role, via: 'pooler' }).port);
      expect(client.port).not.toBe(copy.owner.port);
    }
  });

  it('keeps every tenant table apart in every statement', async () => {
    const { tenantTables } = await copy.audit();
    const names = tenantTables.map(tableName);
    const result = await copy.behaviour();
    for (const part of ['runtime', 'owner', 'auth', 'indirect'] as const) {
      const { checked, findings } = result[part];
      console.log(`${part}: checked ${String(checked.length)} table(s): ${checked.join(', ')}`);
      expect(findings).toEqual([]);
      expect(checked).toEqual(names);
    }
    expect(names.length).toBeGreaterThanOrEqual(MIN_TENANT_TABLES + SAMPLES.length);
  });
});

/**
 * All sessions of the application share one role, so PostgreSQL shows each the statements of the
 * others, whatever the tenant. Row-level security cannot prevent it; parameters can.
 */
describe('known limit: pg_stat_activity', () => {
  /** What a session in the context of A reads of the last statement of a session of B. */
  async function visible(reader: 'app_runtime' | 'app_auth', text: string, values?: unknown[]) {
    const [a, b] = copy.tenants;
    const context = (tenant: string) => `SELECT set_config('app.tenant_id', '${tenant}', false)`;
    const victim = await copy.connect('app_runtime');
    await victim.query(context(b));
    const { rows: pids } = await victim.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await victim.query(text, values);
    const observer = await copy.connect(reader);
    await observer.query(context(a));
    const { rows } = await observer.query<{ query: string }>(
      'SELECT query FROM pg_stat_activity WHERE pid = $1',
      [pids[0]?.pid],
    );
    return rows.map((row) => row.query);
  }

  it("shows a tenant's session the literals in another tenant's statement", async () => {
    const text = `SELECT id FROM app.leak_sample WHERE code = 'secret-${randomUUID()}'`;
    expect(await visible('app_runtime', text)).toEqual([text]);
  });

  it('shows no value that was sent as a parameter', async () => {
    const text = 'SELECT id FROM app.leak_sample WHERE code = $1';
    expect(await visible('app_runtime', text, [`secret-${randomUUID()}`])).toEqual([text]);
  });

  it('shows app_auth no statement of app_runtime', async () => {
    const text = `SELECT '${randomUUID()}'`;
    expect(await visible('app_auth', text)).toEqual(['<insufficient privilege>']);
  });
});
