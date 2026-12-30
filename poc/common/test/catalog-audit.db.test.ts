// The catalog leak gate on the PoC schema beside the product's tables, which the product's list names,
// with an allow-list of the PoC's own. Only this file of
// `poc/` may import the gate's catalog audit and allow-list (.dependency-cruiser.cjs).
import { createScratchDatabase, repositoryRoot, type ScratchDb } from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOWLIST,
  MIN_TENANT_TABLES,
  type AllowlistItem,
} from '../../../packages/testing/src/leak-gate/allowlist.ts';
import { auditCatalog } from '../../../packages/testing/src/leak-gate/catalog.ts';
import { EXECUTOR_TABLES, TABLES } from '../src/tables.ts';
import { POC_MIGRATIONS } from '../src/world.ts';

/** The one thing the product list does not know: the schema itself. No table is exempted. */
const POC_SCHEMA: AllowlistItem = {
  object: 'poc',
  exempts: ['unknown-schema'],
  reason: 'Throwaway schema of the proof of concept; its tables follow the tenant table contract',
  privileges: { app_runtime: ['USAGE'], app_auth: [], app_queue: [] },
};
/**
 * The two guards of the executor's tables: privileges cannot say "not back" or "not once done".
 * Each is pinned, as every trigger entry is: a change of a guard changes its hash here.
 */
const POC_TRIGGERS: AllowlistItem[] = [
  ['run', 'keep_taint', '42fe097f92f6fcd3773af80723611c467f3312656435f31703c1485a7dbc716a'],
  [
    'run_step',
    'keep_finished_step',
    '81f60e62ec5f6e688747c50783083582587bcd5db3a55ea1033c51875cd4298e',
  ],
].map(([table = '', name = '', sha256 = '']) => ({
  object: `poc.${table}.${name}`,
  exempts: ['table-trigger'],
  reason: 'Refuses an update of its own row; reads and writes nothing else',
  trigger: {
    definition:
      `CREATE TRIGGER ${name} BEFORE UPDATE ON poc.${table} ` +
      `FOR EACH ROW EXECUTE FUNCTION poc.${name}()`,
    sha256,
  },
}));
const POC_ALLOWLIST = [...ALLOWLIST, POC_SCHEMA, ...POC_TRIGGERS];

/** An entry of the product's list for a table that is not there would be a stale one. */
const PRODUCT_MIGRATIONS = [
  ...['platform', 'audit', 'organization', 'identity', 'events', 'authz'],
].map((name) => resolve(repositoryRoot, `packages/${name}/migrations`));
const PRODUCT_TABLES = [
  'app.audit_event',
  'app.entitlement',
  'app.membership',
  'app.module_state',
  'app.org_node',
  'app.processed_event',
  'app.role',
  'app.role_assignment',
  'app.role_grant',
  'app.tenant',
];

type Client = Awaited<ReturnType<ScratchDb['connect']>>;

let scratch: ScratchDb;
const clients: Client[] = [];
let owner: Client;
let roleClients: Record<'app_runtime' | 'app_auth' | 'app_queue', Client>;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: [...PRODUCT_MIGRATIONS, POC_MIGRATIONS],
  });
  const connect = async (role: Parameters<ScratchDb['connect']>[0]) => {
    const client = await scratch.connect(role);
    clients.push(client);
    return client;
  };
  owner = await connect('app_owner');
  roleClients = {
    app_runtime: await connect('app_runtime'),
    app_auth: await connect('app_auth'),
    app_queue: await connect('app_queue'),
  };
});
afterAll(async () => {
  await Promise.all(clients.map((client) => client.end()));
  await scratch.drop();
});

const tables = [...Object.values(TABLES), ...EXECUTOR_TABLES];
const audit = (allowlist: readonly AllowlistItem[] = POC_ALLOWLIST) =>
  auditCatalog(owner, allowlist, {
    roleClients,
    minTenantTables: tables.length + MIN_TENANT_TABLES,
  });

/** Runs `change`, audits, and takes it back with `undo`. */
async function broken(change: string, undo: string) {
  await owner.query(change);
  try {
    return (await audit()).violations.map(({ rule, object }) => `${rule} ${object}`);
  } finally {
    await owner.query(undo);
  }
}

const CANONICAL = `(tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))`;

describe('catalog audit of the PoC schema', () => {
  it('finds every table and no violation', async () => {
    const { tenantTables, violations } = await audit();
    expect(violations).toEqual([]);
    expect(tenantTables.map((t) => `${t.schema}.${t.name}`).sort()).toEqual(
      [...tables, ...PRODUCT_TABLES].toSorted(),
    );
  });

  it('is red without the entry for the schema', async () => {
    const { violations } = await audit([...ALLOWLIST, ...POC_TRIGGERS]);
    expect(violations).toMatchObject([{ rule: 'unknown-schema', object: 'poc' }]);
  });

  it('is red when a policy is replaced by true', async () => {
    expect(
      await broken(
        'ALTER POLICY tenant_isolation ON poc.task USING (true)',
        `ALTER POLICY tenant_isolation ON poc.task USING ${CANONICAL}`,
      ),
    ).toEqual(['policy-exact poc.task']);
  });

  it('is red when row-level security is not forced, or a grant is wider', async () => {
    expect(
      await broken(
        'ALTER TABLE poc.review NO FORCE ROW LEVEL SECURITY',
        'ALTER TABLE poc.review FORCE ROW LEVEL SECURITY',
      ),
    ).toEqual(['rls-forced poc.review']);
    expect(
      await broken(
        'GRANT TRUNCATE ON poc.review TO app_runtime',
        'REVOKE TRUNCATE ON poc.review FROM app_runtime',
      ),
    ).toContain('runtime-grants poc.review');
    expect((await audit()).violations).toEqual([]);
  });
});
