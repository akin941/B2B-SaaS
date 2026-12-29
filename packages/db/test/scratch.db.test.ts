/** A scratch database made from a template is the same as the template, privileges included. */
import type pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createScratchDatabase,
  ScratchRefusedError,
  type ScratchDb,
} from '../src/test-support/index.ts';

let databases: ScratchDb[] = [];
let clients: pg.Client[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.end()));
  for (const database of databases) await database.drop();
  databases = [];
  clients = [];
});

async function create(template?: ScratchDb): Promise<ScratchDb> {
  const database = await createScratchDatabase(template ? { template } : {});
  databases.push(database);
  return database;
}

async function connect(database: ScratchDb, role: Parameters<ScratchDb['connect']>[0]) {
  const client = await database.connect(role);
  clients.push(client);
  return client;
}

describe('createScratchDatabase with a template', () => {
  it('copies the contents, and later changes stay in the copy', async () => {
    const template = await create();
    const setup = await template.connect('app_owner');
    await setup.query(
      'CREATE TABLE app.item (id int PRIMARY KEY); INSERT INTO app.item VALUES (1)',
    );
    await setup.end();

    const copy = await create(template);
    expect(copy.name).not.toBe(template.name);
    const runtime = await connect(copy, 'app_runtime');
    await runtime.query('INSERT INTO app.item VALUES (2)');
    const count = 'SELECT count(*)::int AS n FROM app.item';
    expect((await runtime.query(count)).rows).toEqual([{ n: 2 }]);
    expect((await (await connect(template, 'app_runtime')).query(count)).rows).toEqual([{ n: 1 }]);
  });

  // PostgreSQL does not copy them. The template has those of initdb/per-database/database.sql, so
  // this fails when that file changes and the copy does not follow.
  it('has the privileges of the template on the database itself', async () => {
    const template = await create();
    const copy = await create(template);
    const superuser = await connect(copy, 'superuser');
    const { rows } = await superuser.query<{ name: string; privileges: string[] | null }>(
      `SELECT d.datname AS name, d.datacl::text[] AS privileges FROM pg_database d
       WHERE d.datname = ANY ($1)`,
      [[template.name, copy.name]],
    );
    const of = (name: string) => rows.find((row) => row.name === name)?.privileges?.sort();
    expect(of(template.name)).toEqual(expect.arrayContaining(['app_owner=CT/postgres']));
    expect(of(copy.name)).toEqual(of(template.name));
  });
});

// The name reaches a superuser's SQL, and it can come from the environment.
describe('the name of a template', () => {
  it.each(['template0 OWNER app_runtime', 'aibos', 'scratch_1798000000_0123456789abcdef x', ''])(
    'is refused unless it is a generated one: %j',
    async (name) => {
      await expect(createScratchDatabase({ template: { name } })).rejects.toThrow(
        ScratchRefusedError,
      );
    },
  );
});

describe('the sweep of what runs left behind', () => {
  const HOUR = 60 * 60;

  /** Renames the database as if it had been made `seconds` ago, and returns the new name. */
  async function aged(admin: pg.Client, database: ScratchDb, seconds: number): Promise<string> {
    const name = database.name.replace(/\d{10}/, String(Math.floor(Date.now() / 1000) - seconds));
    await admin.query(`ALTER DATABASE ${database.name} RENAME TO ${name}`);
    database.name = name;
    return name;
  }

  it('keeps a template for a day, and another database for an hour', async () => {
    const admin = await connect(await create(), 'superuser');
    const make = async (template: boolean, seconds: number) => {
      const database = await createScratchDatabase({ asTemplate: template });
      return aged(admin, database, seconds);
    };
    const names = {
      templateOfTwoHours: await make(true, 2 * HOUR),
      templateOfTwoDays: await make(true, 48 * HOUR),
      databaseOfTwoHours: await make(false, 2 * HOUR),
    };
    // The next database made sweeps first.
    await create();
    const { rows } = await admin.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname = ANY ($1)',
      [Object.values(names)],
    );
    const left = rows.map(({ datname }) => datname);
    try {
      expect(left).toEqual([names.templateOfTwoHours]);
    } finally {
      for (const name of left) await admin.query(`DROP DATABASE ${name}`);
    }
  });
});
