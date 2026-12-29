/**
 * Rows that the world of the route leak suite needs and no command of a package writes: a marker in
 * every name, and a change in the tables that only the platform touches. In the caller's
 * transaction, so under the tenant's row-level security.
 */
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';

/** Appends `marker` to the name of the tenant. Nodes are renamed with their command. */
export async function markTenantName(tx: TenantTx, marker: string): Promise<void> {
  await sql`UPDATE app.tenant SET name = name || ${` ${marker}`}`.execute(tx);
}

/** A new `processed_event` row and a new version of the tenant's own row. */
export async function growPlatformRows(tx: TenantTx, ctx: TenantContext): Promise<void> {
  await sql`INSERT INTO app.processed_event (tenant_id, consumer, event_id)
            VALUES (${ctx.tenantId}, 'test.grown', ${newId()})`.execute(tx);
  await sql`UPDATE app.tenant SET version = version + 1`.execute(tx);
}
