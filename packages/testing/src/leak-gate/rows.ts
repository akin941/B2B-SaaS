/**
 * One valid row per tenant table, for the behaviour suite. The suite takes its tables from the
 * catalog; a tenant table without a factory fails it (README.md, "Satır fabrikaları").
 */

/** What the suite needs of a transaction: a `pg` client is one. */
export interface Tx {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export interface NewRow {
  /**
   * Every column the row needs except `tenant_id`, which the suite adds itself. The primary key
   * columns must be here, with values never used before.
   */
  values: Readonly<Record<string, unknown>>;
  /**
   * One column outside the primary key and another valid value for it. All of the tenant's rows
   * get this value at once, so the column must not be part of a unique constraint.
   */
  change: { readonly column: string; readonly value: unknown };
}

export type WritePrivilege = 'UPDATE' | 'DELETE';

export interface RowFactory {
  /**
   * What `app_runtime` must NOT be able to do, for an append-only table. It is checked, not
   * trusted: a statement that works although it is named here is a finding, and so is one that
   * is refused although it is not.
   */
  denied?: readonly WritePrivilege[];
  /**
   * Inserts the rows the new one refers to, as this tenant, and returns the new row WITHOUT
   * inserting it: the suite does that in every way it has to test, so that only this table's
   * policy can refuse it, never the one of a parent.
   */
  row(tx: Tx, tenantId: string): Promise<NewRow>;
}

/** By `schema.table`. */
export type RowFactories = ReadonlyMap<string, RowFactory>;

const registered = new Map<string, RowFactory>();

export const rowFactories: RowFactories = registered;

export function registerRowFactory(table: string, factory: RowFactory): void {
  if (registered.has(table)) throw new Error(`Two row factories for ${table}`);
  registered.set(table, factory);
}
