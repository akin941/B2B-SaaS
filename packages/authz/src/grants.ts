/** The rows of `app.role_grant`: read, written, and what the audit says of a change of them. */
import { diffFields, recordAudit, type FieldClass } from '@aibos/audit';
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import type { Scope } from './catalogue.ts';
import type { Grant } from './presets.ts';
import type { AuthzTables } from './tables.ts';

export const tables = (tx: TenantTx) => tx.$extendTables<AuthzTables>();

const byKey = (a: Grant, b: Grant) => (a.permission < b.permission ? -1 : 1);

export async function grantsOf(tx: TenantTx, roleId: string): Promise<Grant[]> {
  const rows = await tables(tx)
    .selectFrom('app.role_grant')
    .select(['permission_key', 'scope'])
    .where('role_id', '=', roleId)
    .execute();
  return rows
    .map(({ permission_key, scope }) => ({
      permission: permission_key as Grant['permission'],
      scope,
    }))
    .sort(byKey);
}

/**
 * Adds those of `grants` that the catalogue of the database holds, with that scope, and returns
 * them. The caller says what a missing one means.
 */
export async function insertGrants(
  tx: TenantTx,
  ctx: TenantContext,
  roleId: string,
  grants: readonly Grant[],
): Promise<Grant[]> {
  if (grants.length === 0) return [];
  const ids = grants.map(() => newId());
  const keys = grants.map(({ permission }) => permission);
  const scopes = grants.map(({ scope }) => scope);
  const { rows } = await sql<{ permission_key: Grant['permission']; scope: Scope }>`
    INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
    SELECT ${ctx.tenantId}::uuid, wanted.id, ${roleId}::uuid, p.key, wanted.scope
    FROM unnest(${ids}::uuid[], ${keys}::text[], ${scopes}::text[]) AS wanted (id, key, scope)
    JOIN app.permission AS p ON p.key = wanted.key
    WHERE p.removed_at IS NULL AND wanted.scope = ANY (p.scopes)
    RETURNING permission_key, scope`.execute(tx);
  return rows
    .map(({ permission_key, scope }) => ({ permission: permission_key, scope }))
    .sort(byKey);
}

export async function deleteGrants(
  tx: TenantTx,
  roleId: string,
  permissions: readonly string[],
): Promise<void> {
  if (permissions.length === 0) return;
  await tables(tx)
    .deleteFrom('app.role_grant')
    .where('role_id', '=', roleId)
    .where('permission_key', 'in', permissions)
    .execute();
}

/** The most fields that one event of the audit holds (`MAX_FIELD_CHANGES`). */
const PER_EVENT = 100;

export interface RoleEvent {
  readonly actionKey: string;
  readonly actionVersion: number;
  readonly roleId: string;
  /** Fields of the role itself, as `diffFields` takes them. */
  readonly before: object | null;
  readonly after: object;
  readonly grantsBefore: readonly Grant[];
  readonly grantsAfter: readonly Grant[];
}

const FIELDS: Readonly<Record<string, FieldClass>> = {
  presetKey: 'normal',
  name: 'normal',
  // Free text of a person: only that it changed.
  description: 'sensitive',
  status: 'normal',
  version: 'normal',
};

const fieldsOf = (grants: ReadonlyMap<string, Scope>, keys: readonly string[]) =>
  Object.fromEntries(
    keys.flatMap((key) => {
      const scope = grants.get(key);
      return scope ? [[`grants.${key}`, scope]] : [];
    }),
  );

/**
 * The event of a change of a role, in its transaction: the fields that differ, and each permission
 * whose scope differs as `grants.<key>`, old and new. A larger difference than one event holds goes
 * into several of the same request.
 */
export async function recordRole(
  tx: TenantTx,
  ctx: TenantContext,
  event: RoleEvent,
): Promise<void> {
  const { actionKey, actionVersion, roleId, before, after } = event;
  const map = (grants: readonly Grant[]) =>
    new Map(grants.map(({ permission, scope }) => [permission as string, scope]));
  const [old, next] = [map(event.grantsBefore), map(event.grantsAfter)];
  const changed = [...new Set([...old.keys(), ...next.keys()])]
    .filter((key) => old.get(key) !== next.get(key))
    .sort();
  const spec = Object.fromEntries(changed.map((key) => [`grants.${key}`, 'normal' as const]));
  let fieldChanges = diffFields(before, after, FIELDS);
  let index = 0;
  do {
    const keys = changed.slice(index, index + PER_EVENT - fieldChanges.length);
    index += keys.length;
    fieldChanges = [
      ...fieldChanges,
      ...diffFields(fieldsOf(old, keys), fieldsOf(next, keys), spec),
    ];
    await recordAudit(tx, ctx, {
      ...{ actionKey, actionVersion, resourceType: 'role', resourceId: roleId },
      ...{ outcome: 'succeeded', fieldChanges },
    });
    fieldChanges = [];
  } while (index < changed.length);
}
