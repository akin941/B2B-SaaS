/**
 * The rows of one tenant in every table that holds tenant data, read through the application's own
 * gate in that tenant's context, for the route leak gate. The table list comes from the catalog, so
 * that a new table is read without anyone adding it. Rows are chosen by their tenant column as
 * well, so that the answer does not depend on the policy that is under test.
 */
import { newId, TenantId } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { AUDIT_TABLE, type Probe } from '../leak-gate/routes.ts';

/** The tenant root: the row is the tenant. */
const ROOT = 'app.tenant';

/**
 * Tables with a tenant column that `app_runtime` may not read, each with why it is left out. Any
 * other one fails the probe.
 */
const UNREADABLE: Readonly<Record<string, string>> = {
  'app.active_tenant': 'belongs to a person, not to a tenant; only app_auth reads it',
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

async function tablesOf(tx: TenantTx) {
  const { rows } = await sql<{ schema: string; name: string; readable: boolean }>`
    SELECT n.nspname AS schema, c.relname AS name,
           has_table_privilege(c.oid, 'SELECT') AS readable
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY 1, 2`.execute(tx);
  const found = rows.flatMap(({ schema, name, readable }) => {
    const table = `${schema}.${name}`;
    if (readable) return [{ table, column: 'tenant_id' }];
    if (!UNREADABLE[table]) throw new Error(`The probe cannot read ${table}`);
    return [];
  });
  return [{ table: ROOT, column: 'id' }, ...found];
}

export function tenantProbe(db: Db): Probe {
  // The catalog does not change while a suite runs.
  let listed: ReturnType<typeof tablesOf> | undefined;
  return (tenantId) => {
    const context = issueTenantContext(db, {
      tenantId: TenantId.parse(tenantId),
      actor: { type: 'system', name: 'route-leak-probe' },
      requestId: newId(),
    });
    return db.withTenantTx(context, async (tx) => {
      const listedTables = await (listed ??= tablesOf(tx));
      // One statement for all of them: the suite reads a tenant hundreds of times.
      // `xmin` changes with every write of a row, one that is undone again included.
      const { rows } = await sql<{ source: string; row: string; version: string }>`
        ${sql.join(
          listedTables.map(
            ({ table, column }) => sql`
              SELECT ${table}::text AS source, to_jsonb(t)::text AS row, t.xmin::text AS version
              FROM ${sql.table(table)} AS t WHERE ${sql.ref(`t.${column}`)} = ${tenantId}`,
          ),
          sql` UNION ALL `,
        )} ORDER BY 1, 2`.execute(tx);
      const tables: Record<string, string> = {};
      const ids = new Set<string>();
      let audit: string[] = [];
      for (const { table } of listedTables) {
        const own = rows.filter(({ source }) => source === table);
        const texts = own.map(({ row }) => row);
        // A tenant that cannot see itself would make every comparison succeed.
        if (table === ROOT && texts.length !== 1) throw new Error('The probe sees no tenant');
        tables[table] = createHash('sha256').update(JSON.stringify(own)).digest('hex');
        for (const text of texts) for (const [id] of text.matchAll(UUID)) ids.add(id);
        if (table === AUDIT_TABLE) audit = texts;
      }
      return { tables, ids, audit };
    });
  };
}
