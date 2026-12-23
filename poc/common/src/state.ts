// `WorldState` for the PoC tables. No statement names a tenant: row-level security alone decides
// which rows a snapshot holds.
import type { TenantTx } from '@aibos/db';
import {
  normalizeSnapshot,
  type StateRecord,
  type StateSnapshot,
  type StateValue,
} from '@aibos/testing';
import { sql } from 'kysely';
import { camelCase, ENTITY_ORDER, TABLES, TECHNICAL_COLUMNS } from './tables.js';

/** PostgreSQL writes an instant in JSON with its own offset and precision. */
const normalised = (column: string, value: StateValue): StateValue =>
  column.endsWith('_at') && typeof value === 'string' ? new Date(value).toISOString() : value;

export async function readSnapshot(tx: TenantTx, tenantKey: string): Promise<StateSnapshot> {
  const records: StateRecord[] = [];
  for (const entity of ENTITY_ORDER) {
    // `to_jsonb` keeps a date a date: the driver would turn it into a local time.
    const { rows } = await sql<{ row: Record<string, StateValue> & { id: string } }>`
      SELECT to_jsonb(t) AS row FROM ${sql.table(TABLES[entity])} AS t`.execute(tx);
    for (const { row } of rows) {
      const fields: Record<string, StateValue> = {};
      const technical: Record<string, StateValue> = {};
      for (const [column, value] of Object.entries(row)) {
        if (column === 'id' || column === 'tenant_id') continue;
        const into = TECHNICAL_COLUMNS.includes(column) ? technical : fields;
        into[camelCase(column)] = normalised(column, value);
      }
      records.push({ entity, id: row.id, fields, technical });
    }
  }
  return normalizeSnapshot(tenantKey, records);
}
