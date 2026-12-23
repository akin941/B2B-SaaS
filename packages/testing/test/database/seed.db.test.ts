/** Seeding through the gates: what arrives, and every way it is refused. */
import { newId, TenantId } from '@aibos/contracts';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localEnv,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { sql, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openGates, type Gates } from '../../src/database/gates.ts';
import { TEMPLATE_VARIABLE, withSeededDatabase } from '../../src/database/seeded.ts';
import { createDbSink, SeedRefusedError } from '../../src/fixture/db-sink.ts';
import { buildTwoTenantFixture } from '../../src/fixture/generator.ts';
import { seedFixture, type FixtureSink } from '../../src/fixture/seed.ts';
import { runSeed } from '../../src/seed-command.ts';

const fixture = buildTwoTenantFixture();
const COUNTS = `
  SELECT (SELECT count(*)::int FROM app.tenant) AS tenants,
         (SELECT count(*)::int FROM app.app_user) AS users,
         (SELECT count(*)::int FROM app.org_node) AS nodes,
         (SELECT count(*)::int FROM app.membership) AS memberships`;

let template: ScratchDb;
beforeAll(async () => {
  template = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
});
afterAll(async () => {
  await template.drop();
});

/** An empty, migrated database, both gates on it and the counts of every tenant together. */
async function withEmpty(
  work: (db: {
    name: string;
    gates: Gates;
    seed: () => Promise<string[]>;
    total: () => Promise<unknown>;
  }) => Promise<void>,
): Promise<void> {
  const scratch = await createScratchDatabase({ template });
  const gates = await openGates(scratch.name, 'pooler');
  const superuser = await scratch.connect('superuser');
  try {
    await work({
      name: scratch.name,
      gates,
      seed: async () => {
        const lines: string[] = [];
        await runSeed(localEnv(), (line) => lines.push(line), scratch.name);
        return lines;
      },
      total: async () => (await superuser.query(COUNTS)).rows[0] as unknown,
    });
  } finally {
    await superuser.end();
    await gates.close();
    await scratch.drop();
  }
}

const SEEDED = { tenants: 2, users: 19, nodes: 20, memberships: 19 };
const REMEDY = /pnpm db:reset.*pnpm db:up.*pnpm db:migrate.*pnpm db:seed/;

async function refusal(work: Promise<unknown>): Promise<Error> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(SeedRefusedError);
  expect((error as Error).message).toMatch(REMEDY);
  return error as Error;
}

describe('pnpm db:seed', () => {
  it('seeds, prints slugs and addresses alone, and refuses a second run', async () => {
    await withEmpty(async ({ seed, total }) => {
      const lines = await seed();
      // And no word about a reset: after success it would read as an instruction to wipe.
      expect(lines).toEqual([
        ...fixture.tenants.map(({ slug }) => `db:seed: tenant ${slug}`),
        ...fixture.users.map(({ email }) => `db:seed: user ${email}`),
      ]);
      expect(await total()).toEqual(SEEDED);
      expect((await refusal(seed())).message).toContain('holds a person');
      expect(await total()).toEqual(SEEDED);
    });
  });

  it('refuses a database that already holds a person, and writes nothing', async () => {
    await withEmpty(async ({ gates, seed, total }) => {
      await gates.authDb.withAuthTx((tx) =>
        sql`INSERT INTO app.app_user (id, email, display_name)
            VALUES (${newId()}, 'someone@example.test', 'Someone')`.execute(tx),
      );
      await refusal(seed());
      expect(await total()).toEqual({ tenants: 0, users: 1, nodes: 0, memberships: 0 });
    });
  });

  it.each(['id', 'slug'] as const)(
    'takes a taken tenant %s for "already seeded"',
    async (taken) => {
      await withEmpty(async ({ gates, seed }) => {
        const [first] = fixture.tenants;
        if (!first) throw new Error('no tenant');
        const id = taken === 'id' ? first.id : newId();
        const slug = taken === 'slug' ? first.slug : 'somebody-else';
        const context = issueTenantContext(gates.db, {
          tenantId: TenantId.parse(id),
          actor: { type: 'system', name: 'test' },
          requestId: newId(),
        });
        await gates.db.withTenantTx(context, (tx) =>
          sql`INSERT INTO app.tenant (id, slug, name, locale, base_currency)
            VALUES (${id}, ${slug}, 'Other', 'en', 'EUR')`.execute(tx),
        );
        expect((await refusal(seed())).message).toContain('Already seeded');
      });
    },
  );

  it('refuses the database that a failed run left partly seeded', async () => {
    await withEmpty(async ({ gates, seed, total }) => {
      const sink = createDbSink(gates);
      const failing: FixtureSink = {
        insert: (entity, tenantId, rows) =>
          tenantId === fixture.tenants[1]?.id
            ? Promise.reject(new Error('injected'))
            : sink.insert(entity, tenantId, rows),
      };
      const run = seedFixture(fixture, failing, ['tenant', 'user', 'orgNode', 'membership']);
      await expect(run).rejects.toThrow('injected');
      const partial = { tenants: 1, users: 19, nodes: 10, memberships: 10 };
      expect(await total()).toEqual(partial);
      await refusal(seed());
      expect(await total()).toEqual(partial);
    });
  });

  // Before a secret is read or a connection made: nothing here is reachable.
  it.each([
    [
      'a host that is not loopback',
      { AIBOS_DB_HOST: 'db.internal.example' },
      'db.internal.example',
    ],
    ['another project', { COMPOSE_PROJECT_NAME: 'aibos-prod' }, 'aibos-prod'],
  ])('refuses %s', async (_, override, named) => {
    const run = runSeed({ ...localEnv(), ...override }, () => undefined);
    await expect(run).rejects.toThrow(SeedRefusedError);
    await expect(runSeed({ ...localEnv(), ...override }, () => undefined)).rejects.toThrow(named);
  });
});

describe('a failure that is not "already seeded"', () => {
  async function failure(work: Promise<unknown>): Promise<Error> {
    const error = await work.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SeedRefusedError);
    return error as Error;
  }

  // Nothing was written, so there is nothing to reset.
  it('names pnpm db:migrate for a database that is not migrated', async () => {
    const scratch = await createScratchDatabase();
    try {
      const error = await failure(runSeed(localEnv(), () => undefined, scratch.name));
      expect(error.message).toContain('pnpm db:migrate');
      expect(error.message).not.toContain('db:reset');
    } finally {
      await scratch.drop();
    }
  });

  it('names the constraint that was broken, and no value', async () => {
    await withEmpty(async ({ gates }) => {
      const sink = createDbSink(gates);
      const [tenant] = fixture.tenants;
      if (!tenant) throw new Error('no tenant');
      await sink.insert('tenant', tenant.id, [tenant]);
      const [root] = fixture.orgNodes;
      if (!root) throw new Error('no node');
      // Two roots of one name: a mistake in the rows, not a database that is seeded already.
      const twins = [root, { ...root, id: newId() }];
      const error = await failure(sink.insert('orgNode', tenant.id, twins));
      expect(error.message).toContain('org_node_sibling_name_key');
      expect(error.message).not.toContain(root.name);
      expect(error.message).not.toContain(tenant.id);
    });
  });
});

describe('the database sink', () => {
  it.each([
    ['role', 'A2-02'],
    ['serviceIdentity', 'A2-06'],
    ['account', 'A3-03'],
    ['task', 'A4-01'],
  ] as const)('refuses %s and names %s', async (entity, task) => {
    await withEmpty(async ({ gates }) => {
      const insert = createDbSink(gates).insert(entity, fixture.tenants[0]?.id ?? '', [{}]);
      await expect(insert).rejects.toThrow(task);
    });
  });
});

describe('withSeededDatabase', () => {
  const counts = async () => {
    const started = performance.now();
    const seeded = await withSeededDatabase();
    console.log(`withSeededDatabase: ${String(Math.round(performance.now() - started))} ms`);
    try {
      const perTenant: unknown[] = [];
      for (const { id } of seeded.fixture.tenants) {
        const context = issueTenantContext(seeded.db, {
          tenantId: TenantId.parse(id),
          actor: { type: 'system', name: 'test' },
          requestId: newId(),
        });
        const { rows } = await seeded.db.withTenantTx(context, (tx) =>
          sql<object>`
            SELECT (SELECT count(*)::int FROM app.tenant) AS tenants,
                   (SELECT count(*)::int FROM app.app_user) AS users,
                   (SELECT count(*)::int FROM app.org_node) AS nodes,
                   (SELECT count(*)::int FROM app.membership) AS memberships`.execute(tx),
        );
        perTenant.push(rows[0]);
      }
      return perTenant;
    } finally {
      await seeded.close();
    }
  };
  const expected = fixture.tenants.map(({ id }) => {
    const members = fixture.memberships.filter((m) => m.tenantId === id);
    return {
      tenants: 1,
      // A tenant reads its members, inactive ones too.
      users: members.length,
      nodes: fixture.orgNodes.filter((n) => n.tenantId === id).length,
      memberships: members.length,
    };
  });

  // Counts would not tell a home node from another node of the same tenant.
  it('has every node where the fixture puts it, and every member at home there', async () => {
    const seeded = await withSeededDatabase();
    try {
      for (const { id } of seeded.fixture.tenants) {
        const context = issueTenantContext(seeded.db, {
          tenantId: TenantId.parse(id),
          actor: { type: 'system', name: 'test' },
          requestId: newId(),
        });
        const read = async <Row>(query: RawBuilder<Row>) =>
          (await seeded.db.withTenantTx(context, (tx) => query.execute(tx))).rows;
        const homes = await read(
          sql<object>`SELECT id, home_node_id FROM app.membership ORDER BY id`,
        );
        const nodes = await read(
          sql<object>`SELECT id, parent_id, type, name FROM app.org_node ORDER BY id`,
        );
        const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? -1 : 1);
        const own = <T extends { tenantId: string }>(rows: readonly T[]) =>
          rows.filter((row) => row.tenantId === id);
        expect(homes).toEqual(
          own(fixture.memberships)
            .map((m) => ({ id: m.id, home_node_id: m.homeNodeId }))
            .sort(byId),
        );
        expect(nodes).toEqual(
          own(fixture.orgNodes)
            .map((n) => ({ id: n.id, parent_id: n.parentId, type: n.type, name: n.name }))
            .sort(byId),
        );
      }
    } finally {
      await seeded.close();
    }
  });

  // SM7: the database goes with the handle, also where a gate fails to close.
  const exists = async (name: string) => {
    const probe = await createScratchDatabase();
    const superuser = await probe.connect('superuser');
    try {
      const { rows } = await superuser.query('SELECT FROM pg_database WHERE datname = $1', [name]);
      return rows.length === 1;
    } finally {
      await superuser.end();
      await probe.drop();
    }
  };

  it('drops its database on close()', async () => {
    const seeded = await withSeededDatabase();
    expect(await exists(seeded.databaseName)).toBe(true);
    await seeded.close();
    expect(await exists(seeded.databaseName)).toBe(false);
  });

  it('drops its database even when a gate fails to close', async () => {
    const seeded = await withSeededDatabase();
    // The handle of a gate is frozen: its class is what can be spied on.
    const gate = Object.getPrototypeOf(seeded.db) as typeof seeded.db;
    const broken = vi.spyOn(gate, 'close').mockRejectedValueOnce(new Error('injected'));
    await expect(seeded.close()).rejects.toThrow('injected');
    broken.mockRestore();
    await seeded.db.close();
    expect(await exists(seeded.databaseName)).toBe(false);
  });

  it('copies the template of the run and holds what the fixture says, per tenant', async () => {
    expect(process.env[TEMPLATE_VARIABLE]).toMatch(/^scratch_template_\d{10}_/);
    expect(await counts()).toEqual(expected);
  });

  it('builds its own template where the run has none', async () => {
    const named = process.env[TEMPLATE_VARIABLE];
    Reflect.deleteProperty(process.env, TEMPLATE_VARIABLE);
    try {
      expect(await counts()).toEqual(expected);
    } finally {
      process.env[TEMPLATE_VARIABLE] = named;
    }
  });
});
