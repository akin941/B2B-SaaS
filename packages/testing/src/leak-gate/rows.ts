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
   * Every column the row needs except the one that says whose it is (`tenant_id`, or `id` of the
   * tenant root), which the suite adds itself. The rest of the primary key must be here, with
   * values never used before.
   */
  values: Readonly<Record<string, unknown>>;
  /**
   * One column outside the primary key and another valid value for it. All of the tenant's rows
   * get this value at once, so the column must not be part of a unique constraint.
   */
  change: { readonly column: string; readonly value: unknown };
}

/** `MOVE` is `UPDATE` of the column that says whose the row is. */
export type WritePrivilege = 'INSERT' | 'UPDATE' | 'DELETE' | 'MOVE';

export interface RowFactory {
  /**
   * What `app_runtime` must NOT be able to do: an append-only table, for one. It is checked, not
   * trusted: a statement that works although it is named here is a finding, and so is one that
   * is refused although it is not. With `INSERT` the suite makes the table's rows as the operator
   * of the deployment does (`BehaviourOptions.runOperator`).
   */
  denied?: readonly WritePrivilege[];
  /**
   * Columns whose values are unique across all tenants, on purpose and on the allowlist. Checked as
   * well: the value of another tenant's row must be refused in them, and in no other column.
   */
  acrossTenants?: readonly string[];
  /**
   * Inserts the rows the new one refers to, as this tenant, and returns the new row WITHOUT
   * inserting it: the suite does that in every way it has to test, so that only this table's
   * policy can refuse it, never the one of a parent. `auth` is a session of `app_auth`, outside
   * that transaction, for parents that only that role may write.
   */
  row(tx: Tx, tenantId: string, auth: Tx): Promise<NewRow>;
}

/** By `schema.table`. */
export type RowFactories = ReadonlyMap<string, RowFactory>;

const registered = new Map<string, RowFactory>();

export const rowFactories: RowFactories = registered;

export function registerRowFactory(table: string, factory: RowFactory): void {
  if (registered.has(table)) throw new Error(`Two row factories for ${table}`);
  registered.set(table, factory);
}

/** What a factory of the two kinds below makes its rows with. */
export interface Hands {
  /** As `app_runtime`, in a transaction of this tenant. */
  as<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  /** A session of `app_auth`. */
  auth: Tx;
}

/** Rows of which each reader may see its own share. */
export interface SharedRows {
  /** By tenant or by person, the keys each may see: exactly these, and none of them nothing. */
  visible: ReadonlyMap<string, readonly string[]>;
  /** Every key that was made, also those that nobody listed above sees. */
  all: readonly string[];
}

/** For a global table: `app_runtime` reads what a tenant may see of it and writes nothing. */
export interface GlobalFactory {
  /** One column with a value of its own in every row. */
  key: string;
  /**
   * For a table of people, in which `app_auth` changes the row of the person it is for: a column it
   * may change and another valid value.
   */
  change?: { readonly column: string; readonly value: unknown };
  /** For two tenants nobody has used before, the first of which sorts before the second. */
  rows(hands: Hands, tenants: readonly [string, string]): Promise<SharedRows>;
}

/** For a tenant table that `app_auth` reads: what a person sees before a tenant is chosen. */
export interface PreLoginFactory {
  /** One column `app_auth` may read, with a value of its own in every row. */
  key: string;
  /** For two people nobody has used before, the first of whom sorts before the second. */
  rows(hands: Hands, people: readonly [string, string]): Promise<SharedRows>;
}

/**
 * For a global table that `app_auth` only adds to and nobody reads: an audit trail. The suite
 * inserts the row itself.
 */
export interface AppendOnlyFactory {
  /**
   * Every column `app_auth` may write, with a new key on each call; the first is the key. A change of
   * each of them is tried.
   */
  values(): Readonly<Record<string, unknown>>;
}

/**
 * For a table that belongs to a person (`person` in the allowlist): `app_auth` reads, adds, changes
 * and removes the rows of the one person its transaction is for.
 */
export interface PersonFactory {
  /** One column with a value of its own in every row. */
  key: string;
  /** A column `app_auth` may change, and another valid value. */
  change: { readonly column: string; readonly value: unknown };
  /**
   * Makes what a row of this person refers to and returns the row WITHOUT inserting it and without
   * the column that says whose it is: the suite adds both. The second value is a tenant it is in.
   */
  row(hands: Hands, person: string): Promise<[Readonly<Record<string, unknown>>, string]>;
}

const persons = new Map<string, PersonFactory>();
export const personFactories: ReadonlyMap<string, PersonFactory> = persons;

export function registerPersonFactory(table: string, factory: PersonFactory): void {
  if (persons.has(table)) throw new Error(`Two factories for the table of a person ${table}`);
  persons.set(table, factory);
}

const appendOnly = new Map<string, AppendOnlyFactory>();
export const appendOnlyFactories: ReadonlyMap<string, AppendOnlyFactory> = appendOnly;

export function registerAppendOnlyFactory(table: string, factory: AppendOnlyFactory): void {
  if (appendOnly.has(table)) throw new Error(`Two factories for the append-only table ${table}`);
  appendOnly.set(table, factory);
}

const globals = new Map<string, GlobalFactory>();
const preLogin = new Map<string, PreLoginFactory>();

export const globalFactories: ReadonlyMap<string, GlobalFactory> = globals;
export const preLoginFactories: ReadonlyMap<string, PreLoginFactory> = preLogin;

export function registerGlobalFactory(table: string, factory: GlobalFactory): void {
  if (globals.has(table)) throw new Error(`Two factories for the global table ${table}`);
  globals.set(table, factory);
}

export function registerPreLoginFactory(table: string, factory: PreLoginFactory): void {
  if (preLogin.has(table)) throw new Error(`Two pre-login factories for ${table}`);
  preLogin.set(table, factory);
}
