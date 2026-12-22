import { describe, expect, it } from 'vitest';
import { buildTwoTenantFixture } from './generator.js';
import { createMemorySink, FIXTURE_ENTITIES, seedFixture, type FixtureEntity } from './seed.js';

const fixture = buildTwoTenantFixture();
const tenantIds = fixture.tenants.map((t) => t.id);

/** Field name to the entity it refers to. */
const REFERENCES: Record<string, FixtureEntity> = {
  tenantId: 'tenant',
  userId: 'user',
  homeNodeId: 'orgNode',
  owningNodeId: 'orgNode',
  orgNodeId: 'orgNode',
  parentId: 'orgNode',
  roleId: 'role',
  membershipId: 'membership',
  ownerMembershipId: 'membership',
  assigneeMembershipId: 'membership',
  doneByMembershipId: 'membership',
  serviceIdentityId: 'serviceIdentity',
  accountId: 'account',
  fromAccountId: 'account',
  toAccountId: 'account',
  typeId: 'relationshipType',
  projectId: 'project',
  checklistId: 'checklist',
};

describe('seedFixture', () => {
  it('inserts users once, then each tenant in turn, never a row before its references', async () => {
    const sink = createMemorySink();
    await seedFixture(fixture, sink, [...FIXTURE_ENTITIES].reverse());

    expect(sink.inserts[0]).toMatchObject({ entity: 'user', tenantId: null });
    const perTenant = FIXTURE_ENTITIES.filter((e) => e !== 'user');
    expect(sink.inserts.slice(1).map((i) => [i.tenantId, i.entity])).toEqual(
      tenantIds.flatMap((tenantId) => perTenant.map((entity) => [tenantId, entity])),
    );

    const inserted = new Set<string>();
    for (const { entity, tenantId, rows } of sink.inserts) {
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows as readonly Record<string, unknown>[]) {
        if (entity !== 'user' && entity !== 'tenant') expect(row['tenantId']).toBe(tenantId);
        for (const [field, value] of Object.entries(row)) {
          if (!(field in REFERENCES) || value === null) continue;
          expect(inserted, `${entity}.${field}`).toContain(value);
        }
        inserted.add(row['id'] as string);
      }
    }
  });

  it('inserts only the requested entities', async () => {
    const sink = createMemorySink();
    await seedFixture(fixture, sink, ['tenant', 'orgNode']);
    expect(sink.inserts.map((i) => i.entity)).toEqual(['tenant', 'orgNode', 'tenant', 'orgNode']);
  });

  it.each([
    [['orgNode'], 'tenant'],
    [['tenant', 'user', 'membership'], 'orgNode'],
    [['tenant', 'user', 'orgNode', 'membership', 'account', 'project', 'task', 'checklist'], null],
    [['tenant', 'user', 'orgNode', 'membership', 'project'], 'account'],
    [['tenant', 'user', 'orgNode', 'membership', 'account', 'task'], 'project'],
  ] as const)('requires the dependencies of %j (missing: %s)', async (entities, missing) => {
    const sink = createMemorySink();
    const run = seedFixture(fixture, sink, entities);
    if (missing === null) {
      await run;
      expect(sink.inserts.length).toBeGreaterThan(0);
    } else {
      await expect(run).rejects.toThrow(missing);
      expect(sink.inserts).toEqual([]);
    }
  });
});
