/**
 * The only way the library reaches the database: its adapter interface on top of the pre-login
 * gate. Every operation is one statement built by Kysely in one transaction of its own; the library
 * is never given a connection, a pool or a Kysely instance, and has no way to migrate.
 *
 * All of it runs in `withAuthTx`: the library names its own subjects, never a person of ours, so
 * there is nobody to open a `withUserTx` for.
 */
import type { AuthDb, AuthTx } from '@aibos/db/bootstrap';
import { createAdapterFactory, type CleanedWhere } from 'better-auth/adapters';

type Row = Record<string, unknown>;
type Tables = { 'auth.user': Row; 'auth.session': Row; 'auth.account': Row };

/** What the library may touch. `verification` is not here: nothing that is switched on needs it. */
const TABLES: Readonly<Record<string, { name: keyof Tables; columns: ReadonlySet<string> }>> = {
  user: {
    name: 'auth.user',
    columns: new Set([
      ...['id', 'name', 'email', 'emailVerified', 'image', 'createdAt', 'updatedAt'],
    ]),
  },
  session: {
    name: 'auth.session',
    columns: new Set([
      ...['id', 'expiresAt', 'token', 'createdAt', 'updatedAt'],
      ...['ipAddress', 'userAgent', 'userId'],
    ]),
  },
  account: {
    name: 'auth.account',
    columns: new Set([
      ...['id', 'accountId', 'providerId', 'userId', 'accessToken', 'refreshToken', 'idToken'],
      ...['accessTokenExpiresAt', 'refreshTokenExpiresAt', 'scope', 'password'],
      ...['createdAt', 'updatedAt'],
    ]),
  },
};

const OPERATORS = {
  eq: '=',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  in: 'in',
} as const;

/** The library asked for something this adapter was not written for. Names only, no value. */
export class AuthStoreError extends Error {
  override readonly name = 'AuthStoreError';
}

function tableOf(model: string): (typeof TABLES)[string] {
  const table = Object.hasOwn(TABLES, model) ? TABLES[model] : undefined;
  if (!table) throw new AuthStoreError(`The model "${model}" is not available`);
  return table;
}

/**
 * Of anything else Kysely would make SQL: a list of an array, an expression of a function. The
 * types of the library say as much, but a type is no check.
 */
const isScalar = (value: unknown): boolean =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  Number.isFinite(value) ||
  (value instanceof Date && !Number.isNaN(value.getTime()));

const isPlainObject = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);

/** Kysely quotes a name whatever it is; this keeps it to the ones that were reviewed. */
function assertColumn(model: string, column: string): void {
  if (!tableOf(model).columns.has(column)) {
    throw new AuthStoreError(`"${model}" has no column "${column}"`);
  }
}

/** What is to be written. */
function checked<T extends object>(model: string, values: T): T {
  // A function in place of the row, or an expression, has no columns to look at.
  if (!isPlainObject(values)) throw new AuthStoreError(`Not a row of "${model}"`);
  for (const [column, value] of Object.entries(values) as [string, unknown][]) {
    assertColumn(model, column);
    if (value !== null && value !== undefined && !isScalar(value)) {
      throw new AuthStoreError(`Not a value for "${column}"`);
    }
  }
  return values;
}

interface Condition {
  readonly field: string;
  readonly operator: (typeof OPERATORS)[keyof typeof OPERATORS];
  readonly value: unknown;
}

/** All of them must hold. What this does not know is refused: leaving it out would widen it. */
function conditionsOf(model: string, where: readonly CleanedWhere[] = []): Condition[] {
  return where.map(({ field, operator, value, connector, mode }) => {
    assertColumn(model, field);
    if (
      !operator ||
      !Object.hasOwn(OPERATORS, operator) ||
      connector !== 'AND' ||
      mode !== 'sensitive'
    ) {
      throw new AuthStoreError(
        `Condition not supported: ${String(connector)} ${String(operator)} ${String(mode)}`,
      );
    }
    const isList = operator === 'in' && Array.isArray(value) && value.length > 0;
    const values: readonly unknown[] = isList ? value : [value];
    if ((operator === 'in' && !isList) || !values.every(isScalar)) {
      throw new AuthStoreError(`Not a value to compare "${field}" with`);
    }
    return { field, operator: OPERATORS[operator as keyof typeof OPERATORS], value };
  });
}

/** For what changes rows: without a condition it would change all of them. */
function someOf(model: string, where: readonly CleanedWhere[]): Condition[] {
  if (where.length === 0) throw new AuthStoreError('A change needs a condition');
  return conditionsOf(model, where);
}

/** What the library may ask of the database. Each is one statement in one transaction. */
export function gateOperations(db: AuthDb) {
  const inAuthTx = <T>(fn: (tx: ReturnType<typeof tables>) => Promise<T>): Promise<T> =>
    db.withAuthTx((tx) => fn(tables(tx)));

  async function remove(model: string, where: readonly CleanedWhere[]): Promise<number> {
    const conditions = someOf(model, where);
    const { numDeletedRows } = await inAuthTx((tx) =>
      tx
        .deleteFrom(tableOf(model).name)
        .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
        .executeTakeFirstOrThrow(),
    );
    return Number(numDeletedRows);
  }

  return {
    create: async <T extends Row>({ model, data }: { model: string; data: T }) =>
      (await inAuthTx((tx) =>
        tx
          .insertInto(tableOf(model).name)
          .values(checked(model, data))
          .returningAll()
          .executeTakeFirstOrThrow(),
      )) as T,
    findOne: async <T>({ model, where }: { model: string; where: CleanedWhere[] }) => {
      const conditions = conditionsOf(model, where);
      const row = await inAuthTx((tx) =>
        tx
          .selectFrom(tableOf(model).name)
          .selectAll()
          .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
          .limit(1)
          .executeTakeFirst(),
      );
      return (row ?? null) as T | null;
    },
    findMany: async <T>(query: {
      model: string;
      where?: CleanedWhere[] | undefined;
      limit: number;
      sortBy?: unknown;
      offset?: number | undefined;
    }) => {
      if (query.sortBy !== undefined || (query.offset ?? 0) !== 0) {
        throw new AuthStoreError('Sorting and paging are not supported');
      }
      if (!Number.isSafeInteger(query.limit) || query.limit < 0) {
        throw new AuthStoreError('The limit is not a number of rows');
      }
      const conditions = conditionsOf(query.model, query.where);
      const rows = await inAuthTx((tx) =>
        tx
          .selectFrom(tableOf(query.model).name)
          .selectAll()
          .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
          .limit(query.limit)
          .execute(),
      );
      return rows as T[];
    },
    count: async ({ model, where }: { model: string; where?: CleanedWhere[] | undefined }) => {
      const conditions = conditionsOf(model, where);
      const { count } = await inAuthTx((tx) =>
        tx
          .selectFrom(tableOf(model).name)
          .select((eb) => eb.fn.countAll<string>().as('count'))
          .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
          .executeTakeFirstOrThrow(),
      );
      return Number(count);
    },
    update: async <T>(query: { model: string; where: CleanedWhere[]; update: T }) => {
      const conditions = someOf(query.model, query.where);
      const row = await inAuthTx((tx) =>
        tx
          .updateTable(tableOf(query.model).name)
          .set(checked(query.model, query.update as Row))
          .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
          .returningAll()
          .executeTakeFirst(),
      );
      return (row ?? null) as T | null;
    },
    updateMany: async (query: { model: string; where: CleanedWhere[]; update: Row }) => {
      const conditions = someOf(query.model, query.where);
      const { numUpdatedRows } = await inAuthTx((tx) =>
        tx
          .updateTable(tableOf(query.model).name)
          .set(checked(query.model, query.update))
          .where((eb) => eb.and(conditions.map((c) => eb(c.field, c.operator, c.value))))
          .executeTakeFirstOrThrow(),
      );
      return Number(numUpdatedRows);
    },
    delete: async ({ model, where }: { model: string; where: CleanedWhere[] }) => {
      await remove(model, where);
    },
    deleteMany: ({ model, where }: { model: string; where: CleanedWhere[] }) =>
      remove(model, where),
  };
}

/**
 * Keeps `keep` living sessions of a person, `current` among them, and ends the rest, the oldest
 * first; whatever is over goes as well. Our own statement, not the library's: it must be one, so
 * that two sign-ins at once cannot leave more. Returns the ids of the rows that are gone: `ended`
 * lived until now, `over` were expired or unused for too long.
 */
export async function endOldestSessions(
  db: AuthDb,
  current: { readonly id: string; readonly userId: string },
  keep: number,
  livingSince: { readonly now: Date; readonly lastUsed: Date },
): Promise<{ readonly ended: string[]; readonly over: string[] }> {
  const rows = await db.withAuthTx((tx) => {
    const others = () =>
      tables(tx)
        .selectFrom('auth.session')
        .select('id')
        .where('userId', '=', current.userId)
        // By name, and not because it is the newest: another process may have a clock that is ahead.
        .where('id', '<>', current.id)
        .where('expiresAt', '>', livingSince.now)
        .where('updatedAt', '>', livingSince.lastUsed)
        .orderBy('createdAt', 'desc')
        .orderBy('id', 'desc')
        .limit(keep - 1);
    return tables(tx)
      .deleteFrom('auth.session')
      .where('userId', '=', current.userId)
      .where('id', '<>', current.id)
      .where('id', 'not in', others())
      .returning(['id', 'expiresAt', 'updatedAt'])
      .execute();
  });
  // As the statement has judged them, by the same two times.
  const lived = ({ expiresAt, updatedAt }: Row) =>
    (expiresAt as Date) > livingSince.now && (updatedAt as Date) > livingSince.lastUsed;
  const ids = (some: Row[]) => some.map(({ id }) => String(id));
  return { ended: ids(rows.filter(lived)), over: ids(rows.filter((row) => !lived(row))) };
}

export const gateAdapter = (db: AuthDb) =>
  createAdapterFactory({
    config: {
      adapterId: 'pre-login-gate',
      supportsNumericIds: false,
      supportsDates: true,
      supportsBooleans: true,
      // Each operation stands alone. Nothing we use needs two of them to succeed together:
      // ../accounts.ts and the port say what happens between them.
      transaction: false,
    },
    adapter: () => gateOperations(db),
  });

const tables = (tx: AuthTx) => tx.$extendTables<Tables>();
