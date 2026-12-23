/**
 * The library never migrates: whether our migration still makes the tables it expects is found out
 * here, before an upgrade is merged. Who may touch them is the leak gate's; what the roles really
 * get is tried here as well.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthDb } from '@aibos/db/bootstrap';
import { expectedSchema, type LibraryConfig } from '../src/better-auth/library.ts';
import { openTestDatabase, QUICK_HASHING, type TestDatabase } from './support/database.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(async () => {
  await database.close();
});

/** The config decides nothing about tables; the options made of it are the ones the port uses. */
const CONFIG: LibraryConfig = {
  db: {} as AuthDb,
  ...{ secret: '', origin: 'https://app.example.test', secureCookies: true, absoluteSeconds: 60 },
  hashing: QUICK_HASHING,
  mayOpenSession: () => Promise.resolve(false),
};
/** What our migration has on purpose beyond what the library makes. Nothing else may differ. */
const ADDITIONS = [
  // One account is one way to sign in: a second row for it could carry another password.
  'unique account(providerId,accountId)',
];
const TYPES: Readonly<Record<string, string>> = {
  text: 'string',
  boolean: 'boolean',
  'timestamp with time zone': 'date',
};

/** The facts `expectedSchema` states, of the database. */
async function actual(): Promise<string[]> {
  const { rows } = await database.superuser.query<{ fact: string; type: string | null }>(
    `WITH tables AS (
       SELECT oid, relname FROM pg_class
       WHERE relnamespace = 'auth'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'f')
     ), columns AS (
       SELECT t.oid, t.relname, a.attnum, a.attname, a.attnotnull,
              format_type(a.atttypid, a.atttypmod) AS type
       FROM tables t JOIN pg_attribute a ON a.attrelid = t.oid
       WHERE a.attnum > 0 AND NOT a.attisdropped
     ), names AS (
       SELECT c.oid AS id, c.conrelid, c.contype, c.confrelid, c.confdeltype, c.confupdtype,
              c.convalidated AND c.conenforced AS holds,
              (SELECT string_agg(attname, ',' ORDER BY n) FROM unnest(c.conkey)
                 WITH ORDINALITY k(num, n) JOIN columns ON oid = c.conrelid AND attnum = num) AS own,
              (SELECT string_agg(attname, ',' ORDER BY n) FROM unnest(c.confkey)
                 WITH ORDINALITY k(num, n) JOIN columns ON oid = c.confrelid AND attnum = num) AS other
       FROM pg_constraint c WHERE c.conrelid IN (SELECT oid FROM tables) AND c.contype <> 'n'
     )
     SELECT format('column %s.%s * %s', relname, attname,
                   CASE WHEN attnotnull THEN 'NOT NULL' END) AS fact, type FROM columns
     UNION ALL
     SELECT CASE contype
              WHEN 'p' THEN format('primary key %s(%s)', t.relname, own)
              WHEN 'u' THEN format('unique %s(%s)', t.relname, own)
              WHEN 'f' THEN format('reference %s(%s) to %s(%s) on delete %s%s', t.relname, own,
                confrelid::regclass::text, other,
                CASE confdeltype WHEN 'c' THEN 'cascade' WHEN 'a' THEN 'no action'
                                 ELSE confdeltype::text END,
                CASE WHEN confupdtype <> 'a' OR NOT holds THEN ' and more' END)
              ELSE format('constraint %s on %s', contype, t.relname) END, NULL
     FROM names JOIN tables t ON t.oid = conrelid
     UNION ALL
     -- Those behind a constraint are its own. A partial, invalid or computed one is another fact.
     SELECT format('%s %s(%s)%s', CASE WHEN i.indisunique THEN 'unique index' ELSE 'index' END,
                   t.relname, string_agg(coalesce(a.attname, '?'), ',' ORDER BY n),
                   CASE WHEN i.indpred IS NOT NULL OR NOT i.indisvalid THEN ' in part' END), NULL
     FROM pg_index i JOIN tables t ON t.oid = i.indrelid
     CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY k(num, n)
     LEFT JOIN columns a ON a.oid = t.oid AND a.attnum = num
     WHERE NOT EXISTS (SELECT FROM pg_constraint c WHERE c.conindid = i.indexrelid
                         AND c.contype IN ('p', 'u'))
     GROUP BY i.indexrelid, i.indisunique, i.indisvalid, i.indpred, t.relname`,
  );
  const plain = (text: string) => text.replace(/auth\."?(\w+)"?\(/, '$1(');
  return rows
    .map(({ fact, type }) => plain(fact.replace('*', TYPES[type ?? ''] ?? String(type))).trim())
    .sort();
}
const expected = () => [...expectedSchema(CONFIG), ...ADDITIONS].sort();

describe('the tables of the library', () => {
  it('are the ones it makes with our options, and what we added by name', async () => {
    const facts = expected();
    for (const fact of [
      'unique session(token)',
      'unique user(email)',
      'index session(userId)',
      'primary key account(id)',
      'reference session(userId) to user(id) on delete cascade',
    ]) {
      expect(facts).toContain(fact);
    }
    expect(await actual()).toEqual(facts);
    // Every addition is one: the library does not make it by itself.
    for (const fact of ADDITIONS) expect(expectedSchema(CONFIG)).not.toContain(fact);
  });

  it.each([
    ['a missing column', 'ALTER TABLE auth."session" DROP COLUMN "userAgent"'],
    ['a column too many', 'ALTER TABLE auth."user" ADD COLUMN "role" text'],
    ['another type', 'ALTER TABLE auth."user" ALTER COLUMN "image" TYPE varchar(9)'],
    ['a column that may be empty', 'ALTER TABLE auth."session" ALTER COLUMN "token" DROP NOT NULL'],
    ['a missing table', 'DROP TABLE auth."verification"'],
    ['a table too many', 'CREATE TABLE auth."organization" ("id" text)'],
    ['tokens that may repeat', 'ALTER TABLE auth."session" DROP CONSTRAINT session_token_key'],
    ['addresses that may repeat', 'ALTER TABLE auth."user" DROP CONSTRAINT user_email_key'],
    ['accounts that may repeat', 'ALTER TABLE auth."account" DROP CONSTRAINT account_provider_key'],
    [
      'sessions that outlive their user',
      'ALTER TABLE auth."session" DROP CONSTRAINT "session_userId_fkey"',
    ],
    [
      'a reference that refuses instead of deleting',
      `ALTER TABLE auth."session" DROP CONSTRAINT "session_userId_fkey",
         ADD FOREIGN KEY ("userId") REFERENCES auth."user" ("id")`,
    ],
    ['a missing key', 'ALTER TABLE auth."account" DROP CONSTRAINT account_pkey'],
    ['a missing index', 'DROP INDEX auth."session_userId_idx"'],
    [
      'uniqueness for some rows only',
      `ALTER TABLE auth."session" DROP CONSTRAINT session_token_key;
       CREATE UNIQUE INDEX ON auth."session" ("token") WHERE "userAgent" = ''`,
    ],
    ['a check of its own', `ALTER TABLE auth."user" ADD CHECK ("name" = '')`],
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
