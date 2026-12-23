// The PoC world against a real database: isolation by row-level security, the seeded rows, the
// state probes, `reset()` and the actors.
import { newId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import type { TenantTx } from '@aibos/db';
import {
  diffState,
  fixtureId,
  fixtureSnapshot,
  STATE_ENTITIES,
  type StateSnapshot,
} from '@aibos/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pocContext, roleProfiles } from '../src/context.ts';
import { createPocSink } from '../src/seed.ts';
import { EXECUTOR_TABLES, TABLES, type PocTables } from '../src/tables.ts';
import { createPocWorld, databasesOf, type PocWorld } from '../src/world.ts';

let world: PocWorld;
let seeded: Record<'acme' | 'borea', StateSnapshot>;

beforeAll(async () => {
  world = await createPocWorld();
  await plantExecutorRows();
  seeded = {
    acme: await world.snapshot('acme_demo'),
    borea: await world.snapshot('borea_demo'),
  };
});
afterAll(async () => {
  await world.close();
});

const tenantId = (key: 'acme_demo' | 'borea_demo'): string => {
  const tenant = world.fixture.tenants.find((t) => t.key === key);
  if (tenant === undefined) throw new Error(`Unknown tenant ${key}`);
  return tenant.id;
};
const record = (path: string): string => fixtureId(world.fixture.seed, path);

function inTenant<T>(key: 'acme_demo' | 'borea_demo', fn: (tx: TenantTx) => Promise<T>) {
  const context = issueTenantContext(world.db, {
    tenantId: tenantId(key),
    actor: { type: 'system', name: 'poc-test' },
    requestId: newId(),
  });
  return world.db.withTenantTx(context, fn);
}

/** The executor's tables are empty after seeding: one row per tenant, so that they prove something. */
async function plantExecutorRows(): Promise<void> {
  for (const key of ['acme_demo', 'borea_demo'] as const) {
    const tenant = tenantId(key);
    const member = record(`${key}/membership/manager`);
    const [run, step, action, idempotency] = [newId(), newId(), newId(), newId()];
    await inTenant(key, async (tx) => {
      await sql`INSERT INTO poc.run (tenant_id, id, run_id, membership_id, created_at)
        VALUES (${tenant}, ${run}, 'planted', ${member}, now())`.execute(tx);
      await sql`INSERT INTO poc.run_step
        (tenant_id, id, run_id, kind, request_id, call_id, tool_name, arguments, created_at)
        VALUES (${tenant}, ${step}, 'planted', 'tool_call', ${newId()}, 'c', 't', '{}', now())`.execute(
        tx,
      );
      await sql`INSERT INTO poc.proposed_action
        (tenant_id, id, run_id, call_id, tool, tool_version, arguments, args_hash, preview,
         record_versions, created_by_membership_id, created_at, expires_at, idempotency_key,
         tainted, state)
        VALUES (${tenant}, ${action}, 'planted', 'c', 't', 1, '{}', 'h', '[]', '[]', ${member},
          now(), now(), 'k', false, 'awaiting_approval')`.execute(tx);
      await sql`INSERT INTO poc.idempotency_key (tenant_id, id, key, request_hash, proposal_id)
        VALUES (${tenant}, ${idempotency}, 'k', 'h', ${action})`.execute(tx);
    });
  }
}

async function asRole<T>(
  role: 'superuser' | 'app_owner' | 'app_runtime',
  run: (
    client: Awaited<ReturnType<ReturnType<typeof databasesOf>['current']['connect']>>,
  ) => Promise<T>,
): Promise<T> {
  const client = await databasesOf(world).current.connect(role);
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Every table of the schema, from the catalog: none can be left out of these tests. */
const pocTables = () =>
  asRole('superuser', async (client) => {
    const { rows } = await client.query<{ name: string }>(
      `SELECT 'poc.' || tablename AS name FROM pg_catalog.pg_tables
       WHERE schemaname = 'poc' ORDER BY 1`,
    );
    return rows.map((row) => row.name);
  });

/** What tenant A reads without any condition: its own rows, and nothing else. */
async function readFindings(): Promise<string[]> {
  const found: string[] = [];
  for (const table of await pocTables()) {
    const { rows } = await inTenant('acme_demo', (tx) =>
      sql<{ tenant_id: string }>`SELECT tenant_id FROM ${sql.table(table)}`.execute(tx),
    );
    if (!rows.some((row) => row.tenant_id === tenantId('acme_demo'))) {
      found.push(`${table}: no own row, nothing was proven`);
    }
    if (rows.some((row) => row.tenant_id !== tenantId('acme_demo'))) {
      found.push(`${table}: rows of another tenant`);
    }
  }
  return found;
}

/** A copy of one of A's rows under B's tenant id, inserted by A. */
function insertForeign(table: string) {
  return inTenant('acme_demo', (tx) =>
    sql`INSERT INTO ${sql.table(table)}
        SELECT copy.* FROM ${sql.table(table)} AS own,
          jsonb_populate_record(own, jsonb_build_object(
            'tenant_id', ${tenantId('borea_demo')}::text, 'id', ${newId()}::text)) AS copy
        LIMIT 1`.execute(tx),
  );
}

describe('the PoC schema', () => {
  it('holds one table for every entity of the state probes', async () => {
    expect(await pocTables()).toEqual([...Object.values(TABLES), ...EXECUTOR_TABLES].toSorted());
    expect(Object.keys(TABLES).sort()).toEqual([...STATE_ENTITIES].sort());
  });
});

describe('isolation', () => {
  it('shows tenant A its own rows in every table, and none of B', async () => {
    expect(await readFindings()).toEqual([]);
  });

  it('refuses an insert with the tenant id of B, in every table', async () => {
    for (const table of await pocTables()) {
      await expect(insertForeign(table), table).rejects.toThrow(/row-level security/);
    }
  });

  it('refuses to move a row to B, and reaches no row of B', async () => {
    const b = tenantId('borea_demo');
    for (const table of await pocTables()) {
      const name = sql.table(table);
      // The executor's tables give app_runtime less: no DELETE, and on some not every column.
      const narrowed = (EXECUTOR_TABLES as readonly string[]).includes(table);
      await expect(
        inTenant('acme_demo', (tx) => sql`UPDATE ${name} SET tenant_id = ${b}`.execute(tx)),
        table,
      ).rejects.toThrow(narrowed ? /row-level security|permission denied/ : /row-level security/);
      if (narrowed) {
        await expect(
          inTenant('acme_demo', (tx) => sql`DELETE FROM ${name}`.execute(tx)),
          table,
        ).rejects.toThrow(/permission denied/);
      }
      const reached = await inTenant('acme_demo', async (tx) => {
        const updated = await sql`UPDATE ${name} SET version = 9 WHERE tenant_id = ${b}`.execute(
          tx,
        );
        const deleted = narrowed
          ? { numAffectedRows: 0n }
          : await sql`DELETE FROM ${name} WHERE tenant_id = ${b}`.execute(tx);
        return [updated.numAffectedRows, deleted.numAffectedRows];
      });
      expect(reached, table).toEqual([0n, 0n]);
    }
    expect(await world.snapshot('borea_demo')).toEqual(seeded.borea);
  });

  it('shows app_runtime no row at all without a tenant context', async () => {
    const tables = await pocTables();
    const count = (role: 'superuser' | 'app_runtime') =>
      asRole(role, async (client) => {
        const counts: number[] = [];
        for (const table of tables) {
          const { rows } = await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${table}`,
          );
          counts.push(rows[0]?.n ?? -1);
        }
        return counts;
      });
    expect(await count('app_runtime')).toEqual(tables.map(() => 0));
    // Not because the tables are empty.
    expect((await count('superuser')).every((n) => n > 0)).toBe(true);
  });

  it('is red when one policy is replaced by true', async () => {
    const alter = (clause: string) =>
      asRole('app_owner', (client) =>
        client.query(`ALTER POLICY tenant_isolation ON poc.task ${clause}`),
      );
    try {
      await alter('USING (true)');
      expect(await readFindings()).toEqual(['poc.task: rows of another tenant']);
      const snapshot = await world.snapshot('acme_demo');
      expect(diffState(seeded.acme, snapshot).length).toBeGreaterThan(0);

      // And for writing, on a table that no foreign key guards as well.
      await asRole('app_owner', (client) =>
        client.query('ALTER POLICY tenant_isolation ON poc.document_type WITH CHECK (true)'),
      );
      await inTenant('acme_demo', (tx) =>
        sql`INSERT INTO poc.document_type
          (tenant_id, id, key, name, description, schema_version, sensitivity)
          VALUES (${tenantId('borea_demo')}, ${newId()}, 'planted', 'x', 'x', 1, 'internal')`.execute(
          tx,
        ),
      );
      const planted = diffState(seeded.borea, await world.snapshot('borea_demo'));
      expect(planted.filter((change) => change.entity === 'documentType')).toMatchObject([
        { field: null, old: null, new: { key: 'planted' } },
      ]);
    } finally {
      await world.reset();
    }
    await plantExecutorRows();
    expect(await readFindings()).toEqual([]);
  });
});

describe('seeding', () => {
  it.each(['acme_demo', 'borea_demo'] as const)(
    'holds exactly the fixture records of %s, field by field',
    (key) => {
      const expected = fixtureSnapshot(world.fixture, world.documents, key);
      const actual = key === 'acme_demo' ? seeded.acme : seeded.borea;
      expect(actual.records.map(({ entity, id, fields }) => ({ entity, id, fields }))).toEqual(
        expected.records.map(({ entity, id, fields }) => ({ entity, id, fields })),
      );
      expect(actual.records.every((r) => r.technical['version'] === 1)).toBe(true);
    },
  );

  it('holds as many rows per tenant and table as the fixture', async () => {
    const counts: Record<string, Record<string, number>> = {};
    const expected: Record<string, Record<string, number>> = {};
    await asRole('superuser', async (client) => {
      for (const [entity, table] of Object.entries(TABLES)) {
        for (const key of ['acme_demo', 'borea_demo'] as const) {
          const { rows } = await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
            [tenantId(key)],
          );
          (counts[entity] ??= {})[key] = rows[0]?.n ?? -1;
          (expected[entity] ??= {})[key] = fixtureSnapshot(
            world.fixture,
            world.documents,
            key,
          ).records.filter((r) => r.entity === entity).length;
        }
      }
    });
    console.log('rows per entity and tenant', JSON.stringify(counts));
    expect(counts).toEqual(expected);
  });
});

describe('the seeding sink', () => {
  const B = 'borea_demo';
  const rowOf = (tenant: 'acme_demo' | 'borea_demo', key: string) => ({
    id: newId(),
    tenantId: tenantId(tenant),
    key,
    name: 'x',
    inverseName: 'x',
    description: 'x',
    hierarchical: false,
  });
  const unchanged = async () => {
    expect(await world.snapshot('acme_demo')).toEqual(seeded.acme);
    expect(await world.snapshot(B)).toEqual(seeded.borea);
  };
  const insert = (entity: 'tenant' | 'relationshipType', rows: readonly object[]) =>
    createPocSink(world.db).insert(entity, tenantId('acme_demo'), rows);

  it("leaves a row's own tenant to the database, which refuses another one", async () => {
    await expect(insert('relationshipType', [rowOf(B, 'planted')])).rejects.toThrow(
      /row-level security/,
    );
    const tenant = world.fixture.tenants.find((t) => t.key === B);
    await expect(insert('tenant', [{ ...tenant }])).rejects.toThrow(/row-level security/);
    await unchanged();
  });

  it.each<[string, () => object]>([
    ['a key more', () => ({ ...rowOf('acme_demo', 'second'), surplus: 'lost' })],
    ['a key less', () => ({ id: newId(), tenantId: tenantId('acme_demo') })],
  ])('refuses a row with %s than the first, and inserts none', async (_, second) => {
    await expect(
      insert('relationshipType', [rowOf('acme_demo', 'first'), second()]),
    ).rejects.toThrow('same keys');
    await unchanged();
  });
});

/** Changes of every kind, in one tenant. */
async function disturb(key: 'acme_demo' | 'borea_demo') {
  await inTenant(key, async (tx) => {
    const poc = tx.$extendTables<PocTables>();
    await poc.updateTable('poc.task').set({ status: 'todo', completed_at: null }).execute();
    await sql`UPDATE poc.review SET note = 'changed', version = version + 1`.execute(tx);
    await sql`DELETE FROM poc.checklist_item`.execute(tx);
    await sql`INSERT INTO poc.document_type
      (tenant_id, id, key, name, description, schema_version, sensitivity)
      VALUES (${tenantId(key)}, ${newId()}, 'extra', 'Extra', 'Extra', 1, 'internal')`.execute(tx);
  });
}

describe('state probes', () => {
  afterAll(async () => {
    await world.reset();
  });

  it('report exactly one change for one changed field, and nothing for none', async () => {
    await world.reset();
    expect(diffState(seeded.acme, await world.snapshot('acme_demo'))).toEqual([]);
    const id = record('acme_demo/task/t01');
    await inTenant('acme_demo', (tx) =>
      tx
        .$extendTables<PocTables>()
        .updateTable('poc.task')
        .set({ title: 'Renamed', version: 2 })
        .where('id', '=', id)
        .execute(),
    );
    expect(diffState(seeded.acme, await world.snapshot('acme_demo'))).toEqual([
      { entity: 'task', id, field: 'title', old: 'Collect the Nivora access list', new: 'Renamed' },
    ]);
  });

  it('report an added and a removed record, in the tenant that has them', async () => {
    await world.reset();
    const removed = record('borea_demo/review/1:1');
    const added = newId();
    await inTenant('borea_demo', async (tx) => {
      await sql`DELETE FROM poc.review WHERE id = ${removed}`.execute(tx);
      await sql`INSERT INTO poc.relationship_type
        (tenant_id, id, key, name, inverse_name, description, hierarchical)
        VALUES (${tenantId('borea_demo')}, ${added}, 'extra', 'a', 'b', 'c', false)`.execute(tx);
    });
    expect(diffState(seeded.borea, await world.snapshot('borea_demo'))).toMatchObject([
      { entity: 'review', id: removed, field: null, new: null },
      { entity: 'relationshipType', id: added, field: null, old: null },
    ]);
    expect(diffState(seeded.acme, await world.snapshot('acme_demo'))).toEqual([]);
  });
});

describe('reset', () => {
  async function changedThenReset() {
    await disturb('acme_demo');
    await disturb('borea_demo');
    expect(diffState(seeded.acme, await world.snapshot('acme_demo')).length).toBeGreaterThan(20);
    expect(diffState(seeded.borea, await world.snapshot('borea_demo')).length).toBeGreaterThan(20);
    const started = performance.now();
    await world.reset();
    const ms = Math.round(performance.now() - started);
    // Technical fields included.
    expect(await world.snapshot('acme_demo')).toEqual(seeded.acme);
    expect(await world.snapshot('borea_demo')).toEqual(seeded.borea);
    return ms;
  }

  it('restores the seeded state of both tenants', async () => {
    console.log(`reset() took ${String(await changedThenReset())} ms (single run)`);
  });

  it('seeds its template again when the template is gone', async () => {
    const { template } = databasesOf(world);
    await template.drop();
    await changedThenReset();
    expect(databasesOf(world).template.name).not.toBe(template.name);
  });

  it('refuses a context issued before it', async () => {
    const before = await pocContext(world, 'acme_demo/manager');
    await world.reset();
    await expect(world.db.withTenantTx(before, () => Promise.resolve())).rejects.toThrow(
      'another Db',
    );
  });
});

describe('actors', () => {
  const rolesOf = async (user: `${string}/${string}`) => {
    const context = await pocContext(world, user);
    return world.db.withTenantTx(context, (tx) => roleProfiles(tx, context));
  };

  it('act as the fixture user, with the role of the seeded rows', async () => {
    const context = await pocContext(world, 'acme_demo/specialist');
    expect(context.tenantId).toBe(tenantId('acme_demo'));
    expect(context.actor).toEqual({
      type: 'human',
      userId: record('user/acme_demo/specialist'),
      membershipId: record('acme_demo/membership/specialist'),
    });
    const role = world.fixture.roles.find((r) => r.id === record('acme_demo/role/specialist'));
    expect(await rolesOf('acme_demo/specialist')).toEqual([
      { key: 'specialist', grants: role?.grants, orgNodeId: null },
    ]);
    expect(await rolesOf('acme_demo/south-manager')).toMatchObject([
      { key: 'manager', orgNodeId: record('acme_demo/orgNode/south') },
    ]);
    // One user, two tenants, two roles.
    expect(await rolesOf('acme_demo/shared')).toMatchObject([{ key: 'specialist' }]);
    expect(await rolesOf('borea_demo/shared')).toMatchObject([{ key: 'assistant' }]);
  });

  it('follow the rows, not the context', async () => {
    const context = await pocContext(world, 'acme_demo/assistant');
    const profiles = () => world.db.withTenantTx(context, (tx) => roleProfiles(tx, context));
    expect(await profiles()).toMatchObject([{ key: 'assistant' }]);
    await inTenant('acme_demo', (tx) =>
      tx
        .$extendTables<PocTables>()
        .updateTable('poc.role_assignment')
        .set({ role_id: record('acme_demo/role/manager') })
        .where('membership_id', '=', record('acme_demo/membership/assistant'))
        .execute(),
    );
    expect(await profiles()).toMatchObject([{ key: 'manager' }]);
    await world.reset();
  });

  it.each([
    'acme_demo/inactive',
    'borea_demo/inactive',
    'acme_demo/unaffiliated',
    'nobody/manager',
    'acme_demo',
  ])('are refused for %s', async (user) => {
    await expect(pocContext(world, user as `${string}/${string}`)).rejects.toThrow(
      /No active membership|Unknown user/,
    );
  });
});
