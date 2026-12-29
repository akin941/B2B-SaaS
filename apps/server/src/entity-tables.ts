/** Holds the tenant tables of a database to the entities that the code declares. */
import type { Catalogue } from '@aibos/authz';

/**
 * What is wrong, a line each: a table that no entity names and the list does not excuse, and an
 * entry of the list, or a declared table, that no longer fits.
 */
export function undeclaredTables(
  tenantTables: readonly string[],
  catalogue: Pick<Catalogue, 'tables'>,
  excused: Readonly<Record<string, string>>,
): string[] {
  const exists = new Set(tenantTables);
  const declared = new Set(catalogue.tables);
  const listed = Object.entries(excused);
  return [
    ...tenantTables
      .filter((table) => !declared.has(table) && !Object.hasOwn(excused, table))
      .map((table) => `${table} is named by no entity and is not on the list`),
    ...[...declared]
      .filter((table) => !exists.has(table))
      .map((table) => `${table} is named by an entity and is no tenant table`),
    ...listed.flatMap(([table, reason]) => {
      if (!exists.has(table)) return [`${table} is on the list and is no tenant table`];
      if (declared.has(table)) return [`${table} is on the list and declared by an entity`];
      return reason.trim() === '' ? [`${table} is on the list without a reason`] : [];
    }),
  ];
}
