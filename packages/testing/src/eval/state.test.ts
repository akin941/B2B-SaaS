import { describe, expect, it } from 'vitest';
import { buildDocumentSet } from '../fixture/documents.js';
import { buildTwoTenantFixture } from '../fixture/generator.js';
import {
  diffState,
  fixtureSnapshot,
  normalizeSnapshot,
  STATE_ENTITIES,
  type StateRecord,
  type StateSnapshot,
} from './state.js';

const fixture = buildTwoTenantFixture();
const documents = buildDocumentSet(fixture);
const acme = fixtureSnapshot(fixture, documents, 'acme_demo');

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing value');
  return value;
}

const task = must(acme.records.find((r) => r.entity === 'task' && r.fields['status'] === 'todo'));
const edited = (snapshot: StateSnapshot, edit: (records: StateRecord[]) => StateRecord[]) =>
  normalizeSnapshot(snapshot.tenantKey, edit([...snapshot.records]));
const patch = (id: string, change: Partial<StateRecord>) => (records: StateRecord[]) =>
  records.map((r) => (r.id === id ? { ...r, ...change } : r));

describe('fixtureSnapshot', () => {
  it('holds every entity of the tenant, sorted, without tenant ids', () => {
    expect([...new Set(acme.records.map((r) => r.entity))]).toEqual(STATE_ENTITIES);
    expect(acme.records.some((r) => 'tenantId' in r.fields || 'id' in r.fields)).toBe(false);
    expect(acme).toEqual(fixtureSnapshot(fixture, documents, 'acme_demo'));
    expect(() => fixtureSnapshot(fixture, documents, 'nobody')).toThrow('Unknown fixture tenant');
  });
});

describe('diffState', () => {
  it('is empty for no change, whatever order the records and keys come in', () => {
    const shuffled = edited(acme, (records) =>
      records.reverse().map((r) => ({
        ...r,
        fields: Object.fromEntries(Object.entries(r.fields).reverse()),
      })),
    );
    expect(diffState(acme, shuffled)).toEqual([]);
    expect(shuffled).toEqual(acme);
  });

  it('reports exactly one change for one changed field', () => {
    const fields = { ...task.fields, status: 'done' };
    expect(diffState(acme, edited(acme, patch(task.id, { fields })))).toEqual([
      { entity: 'task', id: task.id, field: 'status', old: task.fields['status'], new: 'done' },
    ]);
  });

  it('sees a change inside a list', () => {
    const role = must(acme.records.find((r) => r.entity === 'role'));
    const fields = { ...role.fields, grants: [] };
    expect(diffState(acme, edited(acme, patch(role.id, { fields })))).toMatchObject([
      { entity: 'role', field: 'grants', new: [] },
    ]);
  });

  it('ignores technical fields', () => {
    const after = edited(acme, patch(task.id, { technical: { version: 9 } }));
    expect(diffState(acme, after)).toEqual([]);
  });

  it('reports an added and a removed record', () => {
    const added = { ...task, id: 'extra' };
    const after = edited(acme, (records) => [...records.filter((r) => r.id !== task.id), added]);
    expect(diffState(acme, after)).toEqual([
      { entity: 'task', id: task.id, field: null, old: task.fields, new: null },
      { entity: 'task', id: 'extra', field: null, old: null, new: task.fields },
    ]);
  });

  it('refuses to compare two tenants, or a record listed twice', () => {
    const borea = fixtureSnapshot(fixture, documents, 'borea_demo');
    expect(() => diffState(acme, borea)).toThrow('same tenant');
    expect(() => edited(acme, (records) => [...records, task])).toThrow('each record once');
  });
});
