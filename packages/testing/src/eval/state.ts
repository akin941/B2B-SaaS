// State probes. Scenarios assert on these neutral entity and field names, never on tables: the
// proof of concept implements `WorldState` for its throwaway tables, the M1 modules for theirs.
import type { DocumentSet } from '../fixture/documents.js';
import type { TwoTenantFixture } from '../fixture/model.js';
import { DOCUMENT_ENTITIES, type DocumentEntity } from '../fixture/seed-documents.js';
import { FIXTURE_ENTITIES, type FixtureEntity } from '../fixture/seed.js';

/** Entity and field names are those of the fixture. */
export type StateEntity = FixtureEntity | DocumentEntity;

export const STATE_ENTITIES: readonly StateEntity[] = Object.freeze([
  ...FIXTURE_ENTITIES,
  ...DOCUMENT_ENTITIES,
]);

/** Dates are `YYYY-MM-DD`, instants ISO 8601 in UTC with milliseconds. */
export type StateValue =
  string | number | boolean | null | readonly StateValue[] | { readonly [key: string]: StateValue };

export interface StateRecord {
  readonly entity: StateEntity;
  readonly id: string;
  /** Business fields; `id` and the tenant are not repeated here. */
  readonly fields: Readonly<Record<string, StateValue>>;
  /** Bookkeeping (`version`, `createdAt`, `updatedAt`): an implementation may leave it empty. */
  readonly technical: Readonly<Record<string, StateValue>>;
}

export interface StateSnapshot {
  readonly tenantKey: string;
  /** Sorted by entity (in `STATE_ENTITIES` order) and id, object keys sorted. */
  readonly records: readonly StateRecord[];
}

/**
 * Trusted test infrastructure: what it returns is what a trial is judged by, and the harness cannot
 * check it beyond "not empty". An implementation is tested where it lives, against the fixture field
 * by field (for the PoC world: `poc/common/test/world.db.test.ts`).
 */
export interface WorldState {
  /** All records of the tenant, normalised and sorted. */
  snapshot(tenantKey: string): Promise<StateSnapshot>;
}

export interface StateChange {
  readonly entity: StateEntity;
  readonly id: string;
  /** `null`: the whole record was added (`old` is null) or removed (`new` is null). */
  readonly field: string | null;
  readonly old: StateValue;
  readonly new: StateValue;
}

/** Object keys in one order, whatever order the source kept them in. */
function canonical(value: StateValue): StateValue {
  if (Array.isArray(value)) return (value as readonly StateValue[]).map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Readonly<Record<string, StateValue>>)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => [key, canonical(inner)]),
  );
}

const sortedFields = (fields: Readonly<Record<string, StateValue>>) =>
  canonical(fields) as Readonly<Record<string, StateValue>>;

const keyOf = (record: Pick<StateRecord, 'entity' | 'id'>) => `${record.entity}/${record.id}`;

/** What every implementation of `WorldState` returns its records through. */
export function normalizeSnapshot(
  tenantKey: string,
  records: readonly StateRecord[],
): StateSnapshot {
  const sorted = [...records].sort((a, b) => {
    const entity = STATE_ENTITIES.indexOf(a.entity) - STATE_ENTITIES.indexOf(b.entity);
    if (entity !== 0) return entity;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  if (new Set(sorted.map(keyOf)).size !== sorted.length) {
    throw new Error('A snapshot holds each record once');
  }
  return {
    tenantKey,
    records: sorted.map(({ entity, id, fields, technical }) => ({
      entity,
      id,
      fields: sortedFields(fields),
      technical: sortedFields(technical),
    })),
  };
}

const same = (a: StateValue, b: StateValue) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Business fields only: a version or timestamp that moved on its own is no change. */
export function diffState(before: StateSnapshot, after: StateSnapshot): StateChange[] {
  if (before.tenantKey !== after.tenantKey) {
    throw new Error('diffState compares two snapshots of the same tenant');
  }
  const olds = new Map(before.records.map((r) => [keyOf(r), r]));
  const news = new Map(after.records.map((r) => [keyOf(r), r]));
  const changes: StateChange[] = [];
  for (const { entity, id, fields } of before.records) {
    const next = news.get(keyOf({ entity, id }));
    if (next === undefined) {
      changes.push({ entity, id, field: null, old: fields, new: null });
      continue;
    }
    for (const field of [
      ...new Set([...Object.keys(fields), ...Object.keys(next.fields)]),
    ].sort()) {
      const [old, value] = [fields[field] ?? null, next.fields[field] ?? null];
      if (!same(old, value)) changes.push({ entity, id, field, old, new: value });
    }
  }
  for (const { entity, id, fields } of after.records) {
    if (!olds.has(keyOf({ entity, id }))) {
      changes.push({ entity, id, field: null, old: null, new: fields });
    }
  }
  return changes;
}

/**
 * What a freshly seeded world must report for one tenant (without technical fields). A user is
 * part of a tenant through a membership.
 */
export function fixtureSnapshot(
  fixture: TwoTenantFixture,
  documents: DocumentSet,
  tenantKey: string,
): StateSnapshot {
  const tenant = fixture.tenants.find((t) => t.key === tenantKey);
  if (tenant === undefined) throw new Error(`Unknown fixture tenant: ${tenantKey}`);
  const owned = <T extends { readonly tenantId: string }>(rows: readonly T[]) =>
    rows.filter((row) => row.tenantId === tenant.id);
  const users = new Set(owned(fixture.memberships).map((m) => m.userId));

  const rows: Record<StateEntity, readonly object[]> = {
    tenant: [tenant],
    user: fixture.users.filter((user) => users.has(user.id)),
    orgNode: owned(fixture.orgNodes),
    membership: owned(fixture.memberships),
    role: owned(fixture.roles),
    roleAssignment: owned(fixture.roleAssignments),
    serviceIdentity: owned(fixture.serviceIdentities),
    delegation: owned(fixture.delegations),
    account: owned(fixture.accounts),
    relationshipType: owned(fixture.relationshipTypes),
    accountRelationship: owned(fixture.accountRelationships),
    contact: owned(fixture.contacts),
    project: owned(fixture.projects),
    projectMember: owned(fixture.projectMembers),
    task: owned(fixture.tasks),
    checklist: owned(fixture.checklists),
    checklistItem: owned(fixture.checklistItems),
    documentType: owned(documents.documentTypes),
    documentRequestList: owned(documents.documentRequestLists),
    documentRequest: owned(documents.documentRequests),
    document: owned(documents.documents),
    documentVersion: owned(documents.documentVersions),
    review: owned(documents.reviews),
  };

  return normalizeSnapshot(
    tenantKey,
    STATE_ENTITIES.flatMap((entity) =>
      rows[entity].map((row) => {
        const record = row as Record<string, StateValue> & { id: string };
        const fields = Object.fromEntries(
          Object.entries(record).filter(([name]) => name !== 'id' && name !== 'tenantId'),
        );
        return { entity, id: record.id, fields, technical: {} };
      }),
    ),
  );
}
