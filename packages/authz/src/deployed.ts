/** What the database holds of the catalogue, against what this version of the code declares. */
import { CatalogueError, type Catalogue } from './catalogue.ts';

export interface DeployedModule {
  readonly key: string;
  readonly kind: string;
}

export interface DeployedPermission {
  readonly key: string;
  readonly effect: string;
  /** A migration has marked it removed. */
  readonly removed: boolean;
}

export interface Deployed {
  readonly modules: readonly DeployedModule[];
  readonly permissions: readonly DeployedPermission[];
}

const SHOWN = 10;

/**
 * For the start of a process. What the database holds beside the catalogue is no problem: an older
 * version runs beside a newer one.
 *
 * @throws CatalogueError where a module or permission of the code is not there, or not as it says
 */
export function assertDeployed(catalogue: Catalogue, deployed: Deployed): void {
  const kinds = new Map(deployed.modules.map(({ key, kind }) => [key, kind]));
  const rows = new Map(deployed.permissions.map((row) => [row.key, row]));
  const problems = [
    ...catalogue.modules.flatMap(({ key, kind }) => {
      const found = kinds.get(key);
      if (found === undefined) return [`module ${key} is missing`];
      return found === kind ? [] : [`module ${key} is ${found}, not ${kind}`];
    }),
    ...catalogue.permissions.flatMap(({ key, effect }) => {
      const row = rows.get(key);
      if (!row) return [`permission ${key} is missing`];
      if (row.removed) return [`permission ${key} is marked removed`];
      return row.effect === effect ? [] : [`permission ${key} has the effect ${row.effect}`];
    }),
  ];
  if (problems.length === 0) return;
  const rest = problems.length - SHOWN;
  throw new CatalogueError(
    'The database does not have the permission catalogue of this version: run ' +
      `\`pnpm db:sync-catalogue\` (main.ts sync-catalogue) after the migrations. ` +
      problems.slice(0, SHOWN).join('; ') +
      (rest > 0 ? `; and ${String(rest)} more` : ''),
  );
}
