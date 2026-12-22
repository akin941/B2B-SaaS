/** A scratch database made from a template is the same as the template, privileges included. */
import type pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createScratchDatabase, type ScratchDb } from '../src/test-support/index.ts';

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
