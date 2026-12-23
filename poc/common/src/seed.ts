// The `FixtureSink` of the PoC tables. Rows are written the way the application writes: through
// `withTenantTx`, so row-level security checks every one of them.
import { issueTenantContext } from '@aibos/db/bootstrap';
import type { Db, TenantTx } from '@aibos/db';
import { newId } from '@aibos/contracts';
import {
  FIXTURE_ENTITIES,
  seedDocuments,
  seedFixture,
  type DocumentSet,
  type DocumentSink,
  type FixtureSink,
  type FixtureUser,
  type StateEntity,
  type TwoTenantFixture,
} from '@aibos/testing';
import { sql } from 'kysely';
import { snakeCase, TABLES } from './tables.js';

type Values = Record<string, unknown>;

/** A list or an object goes into a `jsonb` column: the driver would send a list as an array. */
const column = ([name, value]: [string, unknown]): [string, unknown] => [
  snakeCase(name),
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value,
];

async function insertRows(tx: TenantTx, entity: StateEntity, rows: readonly Values[]) {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0] ?? {});
  // The columns are those of the first row: a key another row adds would be left out unseen.
  const alike = (row: Values) =>
    Object.keys(row).length === columns.length && columns.every((name) => name in row);
  if (!rows.every(alike)) throw new Error(`'${entity}' rows do not all have the same keys`);
  const tuples = rows.map((row) => sql`(${sql.join(columns.map((name) => row[name]))})`);
  await sql`INSERT INTO ${sql.table(TABLES[entity])}
    (${sql.join(columns.map((name) => sql.ref(name)))}) VALUES ${sql.join(tuples)}`.execute(tx);
}

export function createPocSink(db: Db): FixtureSink & DocumentSink {
  let users: readonly FixtureUser[] = [];

  return {
    async insert(entity: StateEntity, tenantId: string | null, rows: readonly object[]) {
      // Users belong to no tenant in the fixture; a tenant holds those that are its members.
      if (entity === 'user') {
        users = rows as readonly FixtureUser[];
        return;
      }
      if (tenantId === null) throw new Error(`'${entity}' rows need a tenant`);
      const context = issueTenantContext(db, {
        tenantId,
        actor: { type: 'system', name: 'poc-seed' },
        requestId: newId(),
      });
      const columnsOf = (row: object): Values =>
        Object.fromEntries(Object.entries(row).map(column));
      // A row keeps its own tenant, so that row-level security refuses one of another tenant.
      // A tenant row is its own tenant; a user has none and belongs to the context's.
      const values = (row: object): Values =>
        entity === 'tenant'
          ? { ...columnsOf(row), tenant_id: (row as { id: string }).id }
          : columnsOf(row);
      const userValues = (user: FixtureUser): Values => ({
        ...columnsOf(user),
        tenant_id: tenantId,
      });
      await db.withTenantTx(context, async (tx) => {
        if (entity === 'membership') {
          const members = new Set((rows as readonly { userId: string }[]).map((m) => m.userId));
          await insertRows(
            tx,
            'user',
            users.filter((user) => members.has(user.id)).map(userValues),
          );
        }
        await insertRows(tx, entity, rows.map(values));
      });
    },
  };
}

export async function seedPocWorld(
  db: Db,
  fixture: TwoTenantFixture,
  documents: DocumentSet,
): Promise<void> {
  const sink = createPocSink(db);
  await seedFixture(fixture, sink, FIXTURE_ENTITIES);
  await seedDocuments(fixture, documents, sink);
}
