/**
 * The preset roles of the tenants that are there already, written at deploy by the owner of the
 * schema. It adds a preset role that a tenant does not have and touches nothing else: no role that
 * is there, no grant of it and no assignment. So a tenant gains roles that nobody holds, and
 * nobody gains a right.
 */
import { diffFields, MAX_FIELD_CHANGES } from '@aibos/audit';
import { CatalogueError, SCOPES } from './catalogue.ts';
import { SYSTEM_PRESETS, type Preset } from './presets.ts';

/** A connection of the schema's owner, inside one transaction (`@aibos/db/migrate`). */
export interface OwnerQueries {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  /** Bounds every later wait for a lock in the transaction; returns the bound that holds. */
  lockWaitAtMost(ms: number): Promise<number>;
}

/** Forced row-level security hides every row from the owner too: lifted for this transaction. */
const HIDDEN = ['app.tenant', 'app.role', 'app.role_grant', 'app.audit_event'];
const force = (db: OwnerQueries, how: 'FORCE' | 'NO FORCE') =>
  HIDDEN.reduce<Promise<unknown>>(
    (done, table) => done.then(() => db.query(`ALTER TABLE ${table} ${how} ROW LEVEL SECURITY`)),
    Promise.resolve(),
  );

/**
 * One statement for a preset: the role in every tenant that lacks it, its grants, and the events of
 * each. A tenant's own role of the same name keeps it, and the preset gets a longer one. The events
 * are those that `createPresetRoles` writes: the fields of the role by name, then a field for each
 * grant by key, at most $8 to an event (roles-presets.db.test.ts compares the two).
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
  ), changes AS (
    SELECT a.tenant_id, a.id AS role_id, 0 AS part, f.change ->> 'field' AS field, f.change
    FROM added AS a
    CROSS JOIN LATERAL jsonb_array_elements(
      $6::jsonb || jsonb_build_array(jsonb_build_object('field', 'name', 'old', NULL, 'new', a.name))
    ) AS f (change)
    UNION ALL
    SELECT g.tenant_id, g.role_id, 1, g.permission_key,
      jsonb_build_object('field', 'grants.' || g.permission_key, 'old', NULL, 'new', g.scope)
    FROM granted AS g
  ), numbered AS (
    SELECT tenant_id, role_id, change, row_number() OVER (
      PARTITION BY tenant_id, role_id ORDER BY part, field COLLATE "C"
    ) - 1 AS n
    FROM changes
  ), recorded AS (
    INSERT INTO app.audit_event (tenant_id, id, actor_type, actor_id, action_key, action_version,
      resource_type, resource_id, outcome, field_changes, request_id)
    SELECT tenant_id, uuidv7(), 'system', 'system:catalogue-sync', 'authz.role.create', 1,
      'role', role_id, 'succeeded', jsonb_agg(change ORDER BY n), $7::uuid
    FROM numbered
    GROUP BY tenant_id, role_id, n / $8::int
    RETURNING resource_id
  )
  SELECT count(DISTINCT resource_id)::int AS tenants FROM recorded`;

/**
 * The tenants whose role of a preset lacks a grant of it, or holds one less far: what a newer
 * version has added, and what a provisioning before any synchronisation left out. $4: the scopes,
 * narrowest first.
 */
const HOLDING_LESS = `
  SELECT count(*)::int AS tenants FROM app.role AS r
  WHERE r.preset_key = $1 AND EXISTS (
    SELECT FROM unnest($2::text[], $3::text[]) AS wanted (key, scope)
    JOIN app.permission AS p ON p.key = wanted.key
    WHERE p.removed_at IS NULL AND wanted.scope = ANY (p.scopes) AND NOT EXISTS (
      SELECT FROM app.role_grant AS g
      WHERE g.tenant_id = r.tenant_id AND g.role_id = r.id AND g.permission_key = wanted.key
        AND array_position($4::text[], g.scope) >= array_position($4::text[], wanted.scope)
    )
  )`;

/**
 * While `NO FORCE` waits for a table, every later statement on that table waits behind it, sign-in
 * included: given up soon, and the deploy step is run again. The bound is of each wait: with four
 * tables, the first of them held all along, up to about four times as long in the worst case.
 */
const LOCK_WAIT_MS = 2_000;

/** A lock that did not come in time, and a deadlock. */
const again = (waitMs: number): Readonly<Record<string, string>> => ({
  '55P03': `gave up after ${String(waitMs)} ms waiting for a lock on the tables of the tenants`,
  '40P01': 'a deadlock with a transaction of the application on the tables of the tenants',
});

/**
 * Returns what it did and what it only says, a line each: the presets that some tenant lacked, and
 * those that some tenant holds less of than this version declares.
 */
async function addPresetRoles(db: OwnerQueries, presets: readonly Preset[]): Promise<string[]> {
  const done: string[] = [];
  await force(db, 'NO FORCE');
  const { rows } = await db.query('SELECT uuidv7() AS id');
  const requestId = rows[0]?.['id'];
  for (const preset of presets) {
    const fields = diffFields(
      null,
      {
        presetKey: preset.key,
        description: preset.description,
        status: 'active',
        version: 1,
      },
      { presetKey: 'normal', description: 'sensitive', status: 'normal', version: 'normal' },
    );
    const keys = preset.grants.map(({ permission }) => permission);
    const scopes = preset.grants.map(({ scope }) => scope);
    const added = await db.query(ADD, [
      preset.key,
      preset.name,
      preset.description,
      keys,
      scopes,
      JSON.stringify(fields),
      requestId,
      MAX_FIELD_CHANGES,
    ]);
    const tenants = Number(added.rows[0]?.['tenants']);
    if (tenants > 0) done.push(`added preset role ${preset.key} in ${String(tenants)} tenant(s)`);
    const less = await db.query(HOLDING_LESS, [preset.key, keys, scopes, SCOPES]);
    const behind = Number(less.rows[0]?.['tenants']);
    if (behind > 0) {
      done.push(
        `preset role ${preset.key}: ${String(behind)} tenant(s) hold less than this version ` +
          'declares; takePresetGrants applies it',
      );
    }
  }
  // A failure leaves the transaction, and with it row-level security as it was.
  await force(db, 'FORCE');
  return done;
}

/**
 * @throws CatalogueError where the tables of the tenants cannot be had; the caller's transaction,
 * and with it everything that the synchronisation wrote, is then lost
 */
export async function syncPresetRoles(
  db: OwnerQueries,
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Promise<string[]> {
  const waitMs = await db.lockWaitAtMost(LOCK_WAIT_MS);
  try {
    return await addPresetRoles(db, presets);
  } catch (error) {
    const why = again(waitMs)[String((error as { code?: unknown }).code)];
    if (why === undefined) throw error;
    throw new CatalogueError(
      `The catalogue was not synchronised, nothing was changed: ${why}. Run it again`,
      { cause: error },
    );
  }
}
