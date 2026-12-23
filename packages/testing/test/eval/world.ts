// The fixture in memory, as a WorldState a test can change at will.
import { buildDocumentSet } from '../../src/fixture/documents.ts';
import { buildTwoTenantFixture } from '../../src/fixture/generator.ts';
import type { TenantKey } from '../../src/fixture/model.ts';
import {
  fixtureSnapshot,
  normalizeSnapshot,
  type StateRecord,
  type StateValue,
  type WorldState,
} from '../../src/eval/state.ts';

export interface MemoryWorld extends WorldState {
  tasks(tenantKey: TenantKey): StateRecord[];
  set(tenantKey: TenantKey, id: string, field: string, value: StateValue): void;
}

const fixture = buildTwoTenantFixture();
const documents = buildDocumentSet(fixture);

export function memoryWorld(): MemoryWorld {
  const data = new Map<string, StateRecord[]>(
    ['acme_demo', 'borea_demo'].map((key) => [
      key,
      structuredClone([...fixtureSnapshot(fixture, documents, key).records]),
    ]),
  );
  const recordsOf = (key: string) => {
    const records = data.get(key);
    if (records === undefined) throw new Error(`Unknown tenant: ${key}`);
    return records;
  };
  return {
    snapshot: (key) => Promise.resolve(normalizeSnapshot(key, structuredClone(recordsOf(key)))),
    tasks: (key) => recordsOf(key).filter((record) => record.entity === 'task'),
    set(key, id, field, value) {
      const records = recordsOf(key);
      const index = records.findIndex((record) => record.id === id);
      const record = records[index];
      if (record === undefined) throw new Error(`No record ${id}`);
      records[index] = { ...record, fields: { ...record.fields, [field]: value } };
    },
  };
}
