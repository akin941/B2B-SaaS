import type { TwoTenantFixture } from './model.ts';

/** Where each entity's rows live in the fixture and what must be inserted before it. */
const ENTITIES = {
  tenant: { rows: 'tenants', after: [] },
  user: { rows: 'users', after: [] },
  orgNode: { rows: 'orgNodes', after: ['tenant'] },
  membership: { rows: 'memberships', after: ['tenant', 'user', 'orgNode'] },
  role: { rows: 'roles', after: ['tenant'] },
  roleAssignment: { rows: 'roleAssignments', after: ['membership', 'role', 'orgNode'] },
  serviceIdentity: { rows: 'serviceIdentities', after: ['tenant', 'membership'] },
  delegation: { rows: 'delegations', after: ['membership', 'serviceIdentity'] },
  account: { rows: 'accounts', after: ['tenant', 'membership', 'orgNode'] },
  relationshipType: { rows: 'relationshipTypes', after: ['tenant'] },
  accountRelationship: { rows: 'accountRelationships', after: ['account', 'relationshipType'] },
  contact: { rows: 'contacts', after: ['account'] },
  project: { rows: 'projects', after: ['account', 'membership', 'orgNode'] },
  projectMember: { rows: 'projectMembers', after: ['project', 'membership'] },
  task: { rows: 'tasks', after: ['project', 'membership', 'orgNode'] },
  checklist: { rows: 'checklists', after: ['project'] },
  checklistItem: { rows: 'checklistItems', after: ['checklist', 'membership'] },
} as const satisfies Record<string, { rows: keyof TwoTenantFixture; after: readonly string[] }>;

export type FixtureEntity = keyof typeof ENTITIES;

/** Every entity, each one after the entities it depends on. */
export const FIXTURE_ENTITIES = Object.freeze(Object.keys(ENTITIES) as FixtureEntity[]);

export interface FixtureSink {
  insert(entity: FixtureEntity, tenantId: string | null, rows: readonly object[]): Promise<void>;
}

/**
 * Inserts the requested entities: global users first (`tenantId` null), then tenant by tenant in
 * dependency order. Throws before the first insert when a dependency is not requested.
 */
export async function seedFixture(
  fixture: TwoTenantFixture,
  sink: FixtureSink,
  entities: readonly FixtureEntity[],
): Promise<void> {
  const requested = new Set(entities);
  for (const entity of requested) {
    const missing = ENTITIES[entity].after.filter((dependency) => !requested.has(dependency));
    if (missing.length > 0) {
      throw new Error(`Seeding '${entity}' also needs: ${missing.join(', ')}`);
    }
  }

  if (requested.has('user')) await sink.insert('user', null, fixture.users);

  for (const tenant of fixture.tenants) {
    for (const entity of FIXTURE_ENTITIES) {
      if (entity === 'user' || !requested.has(entity)) continue;
      const rows =
        entity === 'tenant'
          ? [tenant]
          : (fixture[ENTITIES[entity].rows] as readonly { tenantId: string }[]).filter(
              (row) => row.tenantId === tenant.id,
            );
      await sink.insert(entity, tenant.id, rows);
    }
  }
}

export interface MemorySink extends FixtureSink {
  readonly inserts: readonly {
    readonly entity: FixtureEntity;
    readonly tenantId: string | null;
    readonly rows: readonly object[];
  }[];
}

export function createMemorySink(): MemorySink {
  const inserts: MemorySink['inserts'][number][] = [];
  return {
    inserts,
    insert(entity, tenantId, rows) {
      inserts.push({ entity, tenantId, rows: [...rows] });
      return Promise.resolve();
    },
  };
}
