/**
 * Writes the catalogue of the code into the database at deploy. It adds, and describes anew; what
 * would take something back, or change what a grant means, is a migration's to say, and stops it
 * with the whole list and nothing written. Of the tenants it adds the preset roles that one lacks
 * and nothing else (sync-presets.ts): no role, grant or assignment that is there is changed.
 *
 * The table of an entity is not stored: nothing that a grant says depends on it in the database.
 * That each tenant table has its entity is judged in the code (catalogue-start.db.test.ts).
 */
import { CatalogueError, type Catalogue, type ModuleKind, type Permission } from './catalogue.ts';
import { SYSTEM_PRESETS, type Preset } from './presets.ts';
import { syncPresetRoles, type OwnerQueries } from './sync-presets.ts';

export interface StoredPermission {
  readonly key: string;
  readonly module: string;
  readonly resource: string;
  readonly action: string;
  readonly effect: string;
  readonly scopes: readonly string[];
  readonly description: string;
  readonly removed: boolean;
}

/** What the database holds of the catalogue, removed entries included. */
export interface Stored {
  readonly modules: readonly {
    readonly key: string;
    readonly kind: string;
    /** A migration has marked it removed. */
    readonly removed: boolean;
  }[];
  readonly permissions: readonly StoredPermission[];
}

export type { OwnerQueries } from './sync-presets.ts';

export interface SyncPlan {
  readonly modules: readonly { readonly key: string; readonly kind: ModuleKind }[];
  readonly added: readonly Permission[];
  readonly changed: readonly {
    readonly permission: Permission;
    readonly addedScopes: readonly string[];
    /** A scope is stored more than once, which is written anew. */
    readonly repeated: boolean;
    readonly described: boolean;
  }[];
}

/** Where the order of a deploy, a removal and a rollback are written. */
export const CATALOGUE_DOCUMENT = 'docs/security/PERMISSION_CATALOGUE.md';

/** @throws CatalogueError listing everything that needs a migration first */
export function planSync(stored: Stored, catalogue: Catalogue): SyncPlan {
  const problems: string[] = [];
  const known = new Map(stored.modules.map((row) => [row.key, row]));
  const modules = catalogue.modules.filter(({ key, kind }) => {
    const found = known.get(key);
    // Core to optional takes it from every tenant; the other way gives it to all of them.
    if (found && found.kind !== kind) {
      problems.push(`module ${key}: ${found.kind} in the database, ${kind} in the code`);
    }
    if (found?.removed) problems.push(`module ${key}: was removed and is declared again`);
    return found === undefined;
  });
  // Also one without a permission: whether a tenant uses it cannot be seen from here.
  const declared = new Set(catalogue.modules.map(({ key }) => key));
  for (const { key, removed } of stored.modules) {
    if (!removed && !declared.has(key)) {
      problems.push(
        `module ${key}: in the database and no longer in the code; a migration marks it removed`,
      );
    }
  }

  const rows = new Map(stored.permissions.map((row) => [row.key, row]));
  for (const row of stored.permissions) {
    if (!row.removed && !catalogue.find(row.key)) {
      problems.push(
        `permission ${row.key}: in the database and no longer in the code; a migration marks it ` +
          'removed (a rename is a removal and an addition)',
      );
    }
  }
  const added: Permission[] = [];
  const changed: SyncPlan['changed'][number][] = [];
  for (const permission of catalogue.permissions) {
    const { key, module, resource, action, effect, scopes, description } = permission;
    const row = rows.get(key);
    if (!row) {
      added.push(permission);
      continue;
    }
    if (row.removed) {
      problems.push(`permission ${key}: was removed and is declared again`);
      continue;
    }
    if (row.module !== module || row.resource !== resource || row.action !== action) {
      problems.push(`permission ${key}: moved from ${row.module}.${row.resource}.${row.action}`);
    }
    if (row.effect !== effect) {
      problems.push(`permission ${key}: the effect changes from ${row.effect} to ${effect}`);
    }
    // As sets: neither the order nor the number of times says anything.
    const held = new Set(row.scopes);
    const lost = [...held].filter((scope) => !(scopes as readonly string[]).includes(scope));
    if (lost.length > 0) {
      problems.push(`permission ${key}: the scope ${lost.join(', ')} disappears`);
    }
    const addedScopes = scopes.filter((scope) => !held.has(scope));
    const repeated = held.size < row.scopes.length;
    const described = row.description !== description;
    if (addedScopes.length > 0 || repeated || described) {
      changed.push({ permission, addedScopes, repeated, described });
    }
  }
  if (problems.length > 0) {
    throw new CatalogueError(
      'The catalogue was not synchronised, nothing was changed. Where this is an older version ' +
        `than the database (${CATALOGUE_DOCUMENT}), do not synchronise and do not remove ` +
        `anything:\n- ${problems.join('\n- ')}`,
    );
  }
  return { modules, added, changed };
}

/**
 * Inside a transaction that holds off every other run and every migration. Returns what it did, and
 * what a tenant is offered and has not taken, a line each; empty where there is neither.
 *
 * @throws CatalogueError before anything is written
 */
export async function syncCatalogue(
  db: OwnerQueries,
  catalogue: Catalogue,
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Promise<string[]> {
  const modules = await db.query(
    'SELECT key, kind, removed_at IS NOT NULL AS removed FROM app.module',
  );
  const permissions = await db.query(
    `SELECT key, module_key AS module, resource, action, effect, scopes, description,
            removed_at IS NOT NULL AS removed
     FROM app.permission ORDER BY key`,
  );
  const plan = planSync(
    {
      modules: modules.rows as unknown as Stored['modules'],
      permissions: permissions.rows as unknown as StoredPermission[],
    },
    catalogue,
  );
  const done: string[] = [];
  for (const { key, kind } of plan.modules) {
    await db.query('INSERT INTO app.module (key, kind) VALUES ($1, $2)', [key, kind]);
    done.push(`added ${kind} module ${key}`);
  }
  for (const each of plan.added) {
    await db.query(
      `INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        each.key,
        each.module,
        each.resource,
        each.action,
        each.effect,
        each.scopes,
        each.description,
      ],
    );
    done.push(`added permission ${each.key}`);
  }
  for (const { permission, addedScopes, repeated, described } of plan.changed) {
    const { key, scopes, description } = permission;
    await db.query('UPDATE app.permission SET scopes = $2, description = $3 WHERE key = $1', [
      key,
      scopes,
      description,
    ]);
    // A line of its own for each scope: it is the one change that lets a grant reach further.
    done.push(...addedScopes.map((scope) => `permission ${key}: scope ${scope} added`));
    if (repeated) done.push(`permission ${key}: a scope was stored twice, now once`);
    if (described) done.push(`permission ${key}: description updated`);
  }
  // After the permissions, which the grants of a preset refer to.
  done.push(...(await syncPresetRoles(db, presets)));
  return done;
}
