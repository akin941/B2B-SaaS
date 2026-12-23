/** The adapter itself: what it does for the library, and everything it refuses to do. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthStoreError, gateAdapter, gateOperations } from '../src/better-auth/database.ts';
import { openTestDatabase, type TestDatabase } from './support/database.ts';

let database: TestDatabase;
let store: ReturnType<typeof gateOperations>;
beforeAll(async () => {
  database = await openTestDatabase();
  store = gateOperations(database.auth);
});
afterAll(async () => {
  await database.close();
});

type Where = Parameters<typeof store.deleteMany>[0]['where'];
const where = (field: string, value: unknown, change: object = {}): Where => [
  { field, value, operator: 'eq', connector: 'AND', mode: 'sensitive', ...change } as Where[number],
];
const date = new Date('2026-01-01T00:00:00Z');
const session = (id: string, userId: string) => ({
  ...{ id, userId, token: `of ${id}`, expiresAt: date, updatedAt: date },
});

/** Two people, one session of the first and two of the second. */
beforeEach(async () => {
  await database.superuser.query('TRUNCATE auth."user" CASCADE');
  for (const id of ['a', 'b']) {
    await store.create({ model: 'user', data: { id, name: '', email: id, emailVerified: false } });
  }
  await store.create({ model: 'session', data: session('1', 'a') });
  for (const id of ['2', '3']) await store.create({ model: 'session', data: session(id, 'b') });
});
const sessions = async () => {
  const { rows } = await database.superuser.query<{ id: string }>(
    'SELECT "id" FROM auth."session" ORDER BY "id"',
  );
  return rows.map(({ id }) => id).join('');
};

describe('the adapter', () => {
  it('finds, counts, changes and deletes what the conditions name, all of them', async () => {
    const find = (condition: Where, limit = 9) =>
      store.findMany<{ id: string }>({ model: 'session', where: condition, limit });
    const ids = async (...args: Parameters<typeof find>) =>
      (await find(...args))
        .map(({ id }) => id)
        .sort()
        .join('');
    expect(await ids(where('userId', 'b'))).toBe('23');
    expect(await ids([...where('userId', 'b'), ...where('id', '3')])).toBe('3');
    expect(await ids(where('id', ['1', '3'], { operator: 'in' }))).toBe('13');
    expect(await ids(where('expiresAt', date, { operator: 'gt' }))).toBe('');
    expect(await ids(where('expiresAt', date, { operator: 'gte' }))).toBe('123');
    expect(await ids([], 1)).toHaveLength(1);
    expect(await store.findOne({ model: 'session', where: where('id', '9') })).toBeNull();
    expect(
      await store.findOne({ model: 'user', where: where('emailVerified', false) }),
    ).toBeTruthy();

    expect(await store.count({ model: 'session', where: where('userId', 'b') })).toBe(2);
    expect(await store.count({ model: 'session' })).toBe(3);
    const update = { updatedAt: new Date('2026-02-02T00:00:00Z') };
    const changed = { model: 'session', where: where('userId', 'b'), update };
    expect(await store.updateMany(changed)).toBe(2);
    const later = where('updatedAt', date, { operator: 'gt' });
    expect(await ids(later)).toBe('23');
    const one = await store.update({ model: 'session', where: where('id', '1'), update });
    expect(one).toMatchObject({ id: '1', ...update });
    expect(await store.deleteMany({ model: 'session', where: where('userId', 'b') })).toBe(2);
    expect(await sessions()).toBe('1');
  });

  const every = (condition: Where) => ({
    findOne: () => store.findOne({ model: 'session', where: condition }),
    findMany: () => store.findMany({ model: 'session', where: condition, limit: 9 }),
    count: () => store.count({ model: 'session', where: condition }),
    update: () => store.update({ model: 'session', where: condition, update: { updatedAt: date } }),
    updateMany: () =>
      store.updateMany({ model: 'session', where: condition, update: { updatedAt: date } }),
    delete: () => store.delete({ model: 'session', where: condition }),
    deleteMany: () => store.deleteMany({ model: 'session', where: condition }),
  });
  /** Compiles to `"userId" = "userId"`, which is true of every row. */
  const always = (eb: { ref: (name: string) => unknown }) => eb.ref('userId');
  const notAValue = 'Not a value to compare "userId" with';

  it.each<[string, Where, string]>([
    ['a function, which would be SQL', where('userId', always), notAValue],
    ['a list where one value belongs', where('userId', ['a', 'b']), notAValue],
    ['a function in a list', where('userId', ['a', always], { operator: 'in' }), notAValue],
    ['an empty list', where('userId', [], { operator: 'in' }), notAValue],
    ['one value where a list belongs', where('userId', 'a', { operator: 'in' }), notAValue],
    ['an object', where('userId', { a: 1 }), notAValue],
    ['null', where('userId', null), notAValue],
    ['nothing', where('userId', undefined), notAValue],
    ['no number', where('userId', NaN), notAValue],
    ['no date', where('userId', new Date('x')), notAValue],
    ['an unknown column', where('role', 'x'), '"session" has no column "role"'],
    [
      'a column that is SQL',
      where('id" = "id" OR "id', 'x'),
      '"session" has no column "id" = "id" OR "id"',
    ],
    ...['ne', 'not_in', 'contains', 'starts_with', 'ends_with', 'toString', undefined].map(
      (operator): [string, Where, string] => [
        `the operator ${String(operator)}`,
        where('userId', 'a', { operator }),
        `Condition not supported: AND ${String(operator)} sensitive`,
      ],
    ),
    ['OR', where('userId', 'a', { connector: 'OR' }), 'Condition not supported: OR eq sensitive'],
    [
      'letter case that does not matter',
      where('userId', 'a', { mode: 'insensitive' }),
      'Condition not supported: AND eq insensitive',
    ],
  ])('refuses in every condition: %s', async (_, condition, message) => {
    for (const [name, run] of Object.entries(every(condition))) {
      await expect(run(), name).rejects.toThrow(new AuthStoreError(message));
    }
    expect(await sessions()).toBe('123');
  });

  it('refuses a change without a condition, which would change everything', async () => {
    const { update, updateMany, delete: one, deleteMany } = every([]);
    for (const run of [update, updateMany, one, deleteMany]) {
      await expect(run()).rejects.toThrow(new AuthStoreError('A change needs a condition'));
    }
    expect(await sessions()).toBe('123');
  });

  it.each(['verification', 'organization', 'toString', 'auth.user'])(
    'refuses the model %s',
    async (model) => {
      const refused = new AuthStoreError(`The model "${model}" is not available`);
      const condition = where('id', 'x');
      const update = { id: 'x' };
      for (const run of [
        () => store.create({ model, data: { id: 'x' } }),
        () => store.findOne({ model, where: condition }),
        () => store.findMany({ model, limit: 9 }),
        () => store.count({ model }),
        () => store.update({ model, where: condition, update }),
        () => store.updateMany({ model, where: condition, update }),
        () => store.deleteMany({ model, where: condition }),
      ]) {
        await expect(run()).rejects.toThrow(refused);
      }
    },
  );

  it('refuses to write what is no value, or into what is no column', async () => {
    for (const wrong of [always, ['a'], { a: 1 }, NaN]) {
      const refused = new AuthStoreError('Not a value for "userAgent"');
      const values = { userAgent: wrong };
      const data = { ...session('4', 'a'), ...values };
      await expect(store.create({ model: 'session', data })).rejects.toThrow(refused);
      const change = { model: 'session', where: where('id', '1'), update: values };
      await expect(store.update(change)).rejects.toThrow(refused);
      await expect(store.updateMany(change)).rejects.toThrow(refused);
    }
    const data = { ...session('4', 'a'), activeOrganizationId: 'x' };
    const refused = new AuthStoreError('"session" has no column "activeOrganizationId"');
    await expect(store.create({ model: 'session', data })).rejects.toThrow(refused);
    expect(await sessions()).toBe('123');
  });

  it('refuses a row that is none', async () => {
    const refused = new AuthStoreError('Not a row of "session"');
    const expression = new (class {
      toOperationNode() {
        return {};
      }
    })();
    for (const wrong of [() => session('4', 'a'), null, 'x', [session('4', 'a')], expression]) {
      const row = wrong as unknown as Record<string, unknown>;
      await expect(store.create({ model: 'session', data: row })).rejects.toThrow(refused);
      const change = { model: 'session', where: where('id', '1'), update: row };
      await expect(store.update(change)).rejects.toThrow(refused);
      await expect(store.updateMany(change)).rejects.toThrow(refused);
    }
    expect(await sessions()).toBe('123');
  });

  it('refuses a limit that is no number of rows', async () => {
    const refused = new AuthStoreError('The limit is not a number of rows');
    for (const wrong of [always, null, undefined, '1', NaN, Infinity, 1.5, -1]) {
      const query = { model: 'session', limit: wrong as unknown as number };
      await expect(store.findMany(query)).rejects.toThrow(refused);
    }
  });

  it('refuses to sort or to skip, rather than to leave it out', async () => {
    const refused = new AuthStoreError('Sorting and paging are not supported');
    for (const more of [{ sortBy: { field: 'id', direction: 'asc' } }, { offset: 1 }]) {
      const query = { model: 'session', limit: 9, ...more };
      await expect(store.findMany(query)).rejects.toThrow(refused);
    }
  });

  it('refuses the same when the library asks', async () => {
    const adapter = gateAdapter(database.auth)({});
    const condition = [{ field: 'userId', value: always as unknown as string }];
    const call = adapter.deleteMany({ model: 'session', where: condition });
    await expect(call).rejects.toThrow(AuthStoreError);
    expect(await sessions()).toBe('123');
  });
});
