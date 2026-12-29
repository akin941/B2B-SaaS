/** What the database holds of the catalogue, against what this version of the code declares. */
import { CatalogueError, type Catalogue } from './catalogue.ts';
import { CATALOGUE_DOCUMENT, planSync, type Stored } from './sync.ts';

const SHOWN = 10;

/** Whether a synchronisation of this version would write what is missing, and not stop. */
function canBeSynchronised(catalogue: Catalogue, stored: Stored): boolean {
  try {
    planSync(stored, catalogue);
    return true;
  } catch (error) {
    if (error instanceof CatalogueError) return false;
    throw error;
  }
}

/**
 * For the start of a process. What the database holds beside the catalogue is no problem: a module,
 * a permission or a scope of a newer version.
 *
 * @throws CatalogueError where a module, permission or scope of the code is not there, or not as it
 * says; the message names the synchronisation only where that would not refuse
 */
export function assertDeployed(catalogue: Catalogue, stored: Stored): void {
  const modules = new Map(stored.modules.map((row) => [row.key, row]));
  const permissions = new Map(stored.permissions.map((row) => [row.key, row]));
  const problems = [
    ...catalogue.modules.flatMap(({ key, kind }) => {
      const found = modules.get(key);
      if (!found) return [`module ${key} is missing`];
      if (found.removed) return [`module ${key} is marked removed`];
      return found.kind === kind ? [] : [`module ${key} is ${found.kind}, not ${kind}`];
    }),
    ...catalogue.permissions.flatMap(({ key, effect, scopes }) => {
      const row = permissions.get(key);
      if (!row) return [`permission ${key} is missing`];
      if (row.removed) return [`permission ${key} is marked removed`];
      if (row.effect !== effect) return [`permission ${key} has the effect ${row.effect}`];
      // A grant could not be given what the code says can be given.
      return scopes
        .filter((scope) => !row.scopes.includes(scope))
        .map((scope) => `permission ${key} lacks the scope ${scope}`);
    }),
  ];
  if (problems.length === 0) return;
  const rest = problems.length - SHOWN;
  const advice = canBeSynchronised(catalogue, stored)
    ? 'run `pnpm db:sync-catalogue` (main.ts sync-catalogue) after the migrations, or this is ' +
      `an older version than the database (${CATALOGUE_DOCUMENT})`
    : 'the synchronisation would refuse it: this is an older version than the database, or a ' +
      `migration is missing (${CATALOGUE_DOCUMENT})`;
  throw new CatalogueError(
    `The database does not have the permission catalogue of this version: ${advice}. ` +
      problems.slice(0, SHOWN).join('; ') +
      (rest > 0 ? `; and ${String(rest)} more` : ''),
  );
}
