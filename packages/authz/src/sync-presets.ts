/**
 * The preset roles of the tenants that are there already, written at deploy by the owner of the
 * schema. It adds a preset role that a tenant does not have and touches nothing else: no role that
 * is there, no grant of it and no assignment. So a tenant gains roles that nobody holds, and
 * nobody gains a right.
 */
import { diffFields } from '@aibos/audit';
import { SYSTEM_PRESETS, type Preset } from './presets.ts';

/** A connection of the schema's owner, inside one transaction (`@aibos/db/migrate`). */
export interface OwnerQueries {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Forced row-level security hides every row from the owner too: lifted for this transaction. */
const HIDDEN = ['app.tenant', 'app.role', 'app.role_grant', 'app.audit_event'];
const force = (db: OwnerQueries, how: 'FORCE' | 'NO FORCE') =>
  HIDDEN.reduce<Promise<unknown>>(
    (done, table) => done.then(() => db.query(`ALTER TABLE ${table} ${how} ROW LEVEL SECURITY`)),
    Promise.resolve(),
  );

/**
 * One statement for a preset: the role in every tenant that lacks it, its grants, and the event of
 * each. A tenant's own role of the same name keeps it, and the preset gets a longer one.
 */
const ADD = `
  WITH added AS (
    INSERT INTO app.role (tenant_id, id, preset_key, name, description)
    SELECT t.id, uuidv7(), $1,
      CASE WHEN EXISTS (
        SELECT FROM app.role AS r
        WHERE r.tenant_id = t.id AND r.status = 'active'
          AND (lower(r.name COLLATE "und-x-icu") = lower($2::text COLLATE "und-x-icu")
            OR lower(r.name COLLATE "tr-x-icu") = lower($2::text COLLATE "tr-x-icu"))
      ) THEN $2::text || ' (' || $1::text || ' ' || right(uuidv7()::text, 8) || ')'
      ELSE $2::text END,
      $3
    FROM app.tenant AS t
    WHERE NOT EXISTS (
      SELECT FROM app.role AS r WHERE r.tenant_id = t.id AND r.preset_key = $1
    )
    RETURNING tenant_id, id, name
  ), granted AS (
    INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
    SELECT a.tenant_id, uuidv7(), a.id, p.key, wanted.scope
    FROM added AS a
    CROSS JOIN unnest($4::text[], $5::text[]) AS wanted (key, scope)
    JOIN app.permission AS p ON p.key = wanted.key
    WHERE p.removed_at IS NULL AND wanted.scope = ANY (p.scopes)
    RETURNING tenant_id, role_id, permission_key, scope
  ), recorded AS (
    INSERT INTO app.audit_event (tenant_id, id, actor_type, actor_id, action_key, action_version,
      resource_type, resource_id, outcome, field_changes, request_id)
    SELECT a.tenant_id, uuidv7(), 'system', 'system:catalogue-sync', 'authz.role.create', 1,
      'role', a.id, 'succeeded',
      $6::jsonb
        || jsonb_build_array(jsonb_build_object('field', 'name', 'old', NULL, 'new', a.name))
        || coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'field', 'grants.' || g.permission_key, 'old', NULL, 'new', g.scope)
            ORDER BY g.permission_key)
          FROM granted AS g WHERE g.tenant_id = a.tenant_id AND g.role_id = a.id
        ), '[]'),
      $7::uuid
    FROM added AS a
    RETURNING 1
  )
  SELECT count(*)::int AS tenants FROM recorded`;

/** Returns what it did, a line for each preset that some tenant lacked. */
export async function syncPresetRoles(
  db: OwnerQueries,
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Promise<string[]> {
  const done: string[] = [];
  await force(db, 'NO FORCE');
  const { rows } = await db.query('SELECT uuidv7() AS id');
  const requestId = rows[0]?.['id'];
  for (const preset of presets) {
    const fields = diffFields(
      null,
      { presetKey: preset.key, status: 'active', version: 1 },
      { presetKey: 'normal', status: 'normal', version: 'normal' },
    );
    const added = await db.query(ADD, [
      preset.key,
      preset.name,
      preset.description,
      preset.grants.map(({ permission }) => permission),
      preset.grants.map(({ scope }) => scope),
      JSON.stringify(fields),
      requestId,
    ]);
    const tenants = Number(added.rows[0]?.['tenants']);
    if (tenants > 0) done.push(`added preset role ${preset.key} in ${String(tenants)} tenant(s)`);
  }
  // A failure leaves the transaction, and with it row-level security as it was.
  await force(db, 'FORCE');
  return done;
}
