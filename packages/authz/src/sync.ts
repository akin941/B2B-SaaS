/**
 * Writes the catalogue of the code into the database at deploy. It adds, and describes anew; what
 * would take something back, or change what a grant means, is a migration's to say, and stops it
 * with the whole list and nothing written. It reads and writes no grant and no role.
 */
import { CatalogueError, type Catalogue, type ModuleKind, type Permission } from './catalogue.ts';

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

export interface Stored {
  readonly modules: readonly { readonly key: string; readonly kind: string }[];
  readonly permissions: readonly StoredPermission[];
}

export interface SyncPlan {
  readonly modules: readonly { readonly key: string; readonly kind: ModuleKind }[];
  readonly added: readonly Permission[];
  /** A new description, or a scope more. */
  readonly changed: readonly Permission[];
}

/** @throws CatalogueError listing everything that needs a migration first */
export function planSync(stored: Stored, catalogue: Catalogue): SyncPlan {
  const problems: string[] = [];
  const kinds = new Map(stored.modules.map(({ key, kind }) => [key, kind]));
  const modules = catalogue.modules.filter(({ key, kind }) => {
    const found = kinds.get(key);
    // Core to optional takes it from every tenant; the other way gives it to all of them.
    if (found !== undefined && found !== kind) {
      problems.push(`module ${key}: ${found} in the database, ${kind} in the code`);
    }
    return found === undefined;
  });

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
  const changed: Permission[] = [];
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
    const lost = row.scopes.filter((scope) => !(scopes as readonly string[]).includes(scope));
    if (lost.length > 0) {
      problems.push(`permission ${key}: the scope ${lost.join(', ')} disappears`);
    }
    if (row.description !== description || scopes.length !== row.scopes.length) {
      changed.push(permission);
    }
  }
  if (problems.length > 0) {
    throw new CatalogueError(
      `The catalogue was not synchronised, nothing was changed:\n- ${problems.join('\n- ')}`,
    );
  }
  return { modules, added, changed };
}

/** A connection of the schema's owner, inside one transaction (`@aibos/db/migrate`). */
export interface OwnerQueries {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * Inside a transaction that holds off every other run and every migration. Returns what it did, a
 * line each; empty where the database was up to date.
 *
 * @throws CatalogueError before anything is written
 */
export async function syncCatalogue(db: OwnerQueries, catalogue: Catalogue): Promise<string[]> {
  const modules = await db.query('SELECT key, kind FROM app.module');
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
  for (const { key, scopes, description } of plan.changed) {
    await db.query('UPDATE app.permission SET scopes = $2, description = $3 WHERE key = $1', [
      key,
      scopes,
      description,
    ]);
    done.push(`updated permission ${key}`);
  }
  return done;
}
