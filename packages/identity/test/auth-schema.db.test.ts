/**
 * The library never migrates: whether our migration still makes the tables it expects is found out
 * here, before an upgrade is merged. Who may touch them is the leak gate's; what the roles really
 * get is tried here as well.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectedTables } from '../src/better-auth/library.ts';
import { openTestDatabase, type TestDatabase } from './support/database.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(async () => {
  await database.close();
});

const TYPES: Readonly<Record<string, string>> = {
  string: 'text',
  boolean: 'boolean',
  date: 'timestamp with time zone',
};

/** `table.column type [NOT NULL]`, of the database. */
async function actual(): Promise<string[]> {
  const { rows } = await database.superuser.query<{ line: string }>(
    `SELECT format('%s.%s %s%s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
                   CASE WHEN a.attnotnull THEN ' NOT NULL' END) AS line
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     WHERE c.relnamespace = 'auth'::regnamespace AND c.relkind IN ('r', 'p')
       AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  return rows.map(({ line }) => line).sort();
}
const expected = () =>
  [...expectedTables()]
    .flatMap(([table, columns]) =>
      [...columns].map(([column, { type, notNull }]) => {
        const known = TYPES[type];
        if (known === undefined) throw new Error(`${table}.${column}: unknown type ${type}`);
        return `${table}.${column} ${known}${notNull ? ' NOT NULL' : ''}`;
      }),
    )
    .sort();

describe('the tables of the library', () => {
  it('are the ones this version expects, column by column', async () => {
    expect(expected().length).toBeGreaterThan(30);
    expect(await actual()).toEqual(expected());
  });

  it.each([
    ['a missing column', 'ALTER TABLE auth."session" DROP COLUMN "userAgent"'],
    ['a column too many', 'ALTER TABLE auth."user" ADD COLUMN "role" text'],
    ['another type', 'ALTER TABLE auth."user" ALTER COLUMN "image" TYPE varchar(9)'],
    ['a column that may be empty', 'ALTER TABLE auth."session" ALTER COLUMN "token" DROP NOT NULL'],
    ['a missing table', 'DROP TABLE auth."verification"'],
    ['a table too many', 'CREATE TABLE auth."organization" ("id" text)'],
  ])('are not with %s', async (_, change) => {
    await database.superuser.query('BEGIN');
    try {
      await database.superuser.query(change);
      expect(await actual()).not.toEqual(expected());
    } finally {
      await database.superuser.query('ROLLBACK');
    }
    expect(await actual()).toEqual(expected());
  });
});

const DENIED = { code: '42501' };
const TABLES = ['user', 'session', 'account', 'verification'];

describe('who reaches them', () => {
  it('not app_runtime, in any way', async () => {
    const client = await database.scratch.connect('app_runtime');
    try {
      for (const table of TABLES) {
        for (const text of [
          `SELECT FROM auth."${table}"`,
          `SELECT "id" FROM auth."${table}"`,
          `INSERT INTO auth."${table}" ("id") VALUES ('x')`,
          `UPDATE auth."${table}" SET "id" = 'x'`,
          `DELETE FROM auth."${table}"`,
          `TRUNCATE auth."${table}"`,
        ]) {
          const message = 'permission denied for schema auth';
          await expect(client.query(text), text).rejects.toMatchObject({ ...DENIED, message });
        }
      }
    } finally {
      await client.end();
    }
  });

  it('not the owner: row-level security is forced', async () => {
    const owner = await database.scratch.connect('app_owner');
    try {
      await database.superuser.query(
        `INSERT INTO auth."user" ("id", "name", "email", "emailVerified") VALUES ('o', '', 'o', false)`,
      );
      expect((await owner.query('SELECT FROM auth."user"')).rowCount).toBe(0);
      expect((await database.superuser.query('SELECT FROM auth."user"')).rowCount).toBe(1);
    } finally {
      await owner.end();
    }
  });

  it('app_auth, with what the port needs and no more', async () => {
    const client = await database.scratch.connect('app_auth');
    try {
      for (const text of [
        'SELECT "password" FROM auth."account"',
        'SELECT "token" FROM auth."session"',
        `UPDATE auth."session" SET "updatedAt" = now() WHERE "id" = 'x'`,
        `DELETE FROM auth."user" WHERE "id" = 'x'`,
      ]) {
        await client.query(text);
      }
      for (const text of [
        // An end that moves, a session or a password that becomes somebody else's.
        `UPDATE auth."session" SET "expiresAt" = now()`,
        `UPDATE auth."session" SET "userId" = 'x'`,
        `UPDATE auth."user" SET "email" = 'x'`,
        `UPDATE auth."account" SET "password" = 'x'`,
        `DELETE FROM auth."account"`,
        ...TABLES.map((table) => `TRUNCATE auth."${table}" CASCADE`),
        `SELECT FROM auth."verification"`,
        `INSERT INTO auth."verification" ("id") VALUES ('x')`,
        `CREATE TABLE auth."mine" ()`,
      ]) {
        await expect(client.query(text), text).rejects.toMatchObject(DENIED);
      }
    } finally {
      await client.end();
    }
  });
});
