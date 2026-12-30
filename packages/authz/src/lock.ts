/** One change of the roles and assignments of a tenant at a time. */
import { AppError } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';

/** For how long a command waits, in all, for another change of its tenant. */
const ROLES_WAIT_MS = 1_000;

/**
 * Until the caller's transaction ends. Two names that differ in case only, a preset made twice and
 * a set of grants replaced by two writers are no conflict to the database. Asked for and asked
 * again, never queued for, as the organization tree does: a waiting command holds a connection that
 * all tenants share. The database takes the same lock when an owner of a tenant is taken away.
 *
 * @throws AppError VERSION_CONFLICT where another change still runs after `ROLES_WAIT_MS`
 */
export async function lockRoles(tx: TenantTx): Promise<void> {
  const until = performance.now() + ROLES_WAIT_MS;
  for (let pause = 10; ; pause = Math.min(pause * 2, 100)) {
    const { rows } = await sql<{ locked: boolean }>`
      SELECT app.try_lock_tenant_topic('authz.roles') AS locked`.execute(tx);
    if (rows[0]?.locked === true) return;
    const left = until - performance.now();
    if (left <= 0) throw new AppError('VERSION_CONFLICT');
    await new Promise((resolve) => setTimeout(resolve, Math.min(pause, left)));
  }
}
