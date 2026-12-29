/**
 * What protects the tenant inside a transaction when the statement filter of the handle does not:
 * everything here runs on a raw connection as app_runtime, opened as the gate opens it. A SELECT,
 * whatever query it runs from text, cannot change the tenant or the `search_path`.
 */
import { newId } from '@aibos/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SQL_TEXT_FUNCTIONS, TENANT_OPENER } from '../src/role-assert.ts';
import type { ScratchDb } from '../src/test-support/index.ts';
import { createSampleDatabase } from './gate.ts';

const PATH = 'pg_catalog, app, pg_temp';
const a = newId();
const b = newId();

let scratch: ScratchDb;
let superuser: pg.Client;

beforeAll(async () => {
  scratch = await createSampleDatabase();
  superuser = await scratch.connect('superuser');
  for (const tenant of [a, b]) {
    const text = 'INSERT INTO app.leak_sample (tenant_id, id, code) VALUES ($1, $2, $3)';
    await superuser.query(text, [tenant, newId(), `code-${tenant}`]);
  }
});

afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

const open = async (client: pg.Client, tenant: string | null = a, actor: string | null = 'x') => {
  await client.query(`BEGIN; SET LOCAL search_path = ${PATH}`);
  await client.query('SELECT app.open_tenant_transaction($1::uuid, $2::text)', [tenant, actor]);
};

const state = async (client: pg.Client) => {
  const { rows } = await client.query<{ tenant: string; path: string; owners: string[] }>(
    `SELECT current_setting('app.tenant_id') AS tenant, current_setting('search_path') AS path,
            ARRAY(SELECT DISTINCT tenant_id::text FROM leak_sample) AS owners`,
  );
  return rows[0];
};

/** Queries a built-in would run from its text argument. */
const SWITCH = `SELECT set_config('app.tenant_id', '${b}', true)`;
const REOPEN = `SELECT app.open_tenant_transaction('${b}', 'y')`;
const PATH_SWITCH = `SELECT set_config('search_path', 'public', true)`;
const UTILITY = `SET LOCAL app.tenant_id = '${b}'`;

const DENIED = '42501';
const REFUSED = '55000';

const attacks: [title: string, text: string, values: unknown[], code: string][] = [
  ['set_config', 'SELECT set_config($1, $2, true)', ['app.tenant_id', b], DENIED],
  ['set_config, emptying the tenant', "SELECT set_config('app.tenant_id', '', true)", [], DENIED],
  ['set_config of the path', PATH_SWITCH, [], DENIED],
  ['a second opening', 'SELECT app.open_tenant_transaction($1, $2)', [b, 'y'], REFUSED],
  ['the same opening again', 'SELECT app.open_tenant_transaction($1, $2)', [a, 'x'], REFUSED],
  ['pg_settings', "UPDATE pg_settings SET setting = 'off' WHERE name = 'row_security'", [], DENIED],
  ...[SWITCH, REOPEN, PATH_SWITCH, UTILITY].flatMap((query): typeof attacks => [
    [`query_to_xml: ${query}`, "SELECT query_to_xml($1, true, false, '')", [query], DENIED],
    [`ts_stat: ${query}`, 'SELECT * FROM ts_stat($1)', [query], DENIED],
    [`ts_rewrite: ${query}`, "SELECT ts_rewrite('a'::tsquery, $1::text)", [query], DENIED],
  ]),
];

describe.each(['direct', 'pooler'] as const)('an open tenant transaction: %s', (via) => {
  let client: pg.Client;
  beforeAll(async () => {
    client = await scratch.connect('app_runtime', via);
  });
  afterAll(async () => {
    await client.end();
  });

  it('has the tenant, the path and only the rows of the tenant, and ends with COMMIT', async () => {
    await open(client);
    expect(await state(client)).toEqual({ tenant: a, path: PATH, owners: [a] });
    await client.query('COMMIT');
    const { rows } = await client.query(
      `SELECT current_setting('app.tenant_id', true) AS tenant,
              (SELECT count(*)::int FROM app.leak_sample) AS n`,
    );
    expect(rows).toEqual([{ tenant: expect.toBeOneOf(['', null]) as unknown, n: 0 }]);
  });

  it.each(attacks)('refuses %s', async (_, text, values, code) => {
    await open(client);
    await expect(client.query(text, values)).rejects.toMatchObject({ code });
    await client.query('ROLLBACK');
  });

  it.each([
    ['no tenant', null, 'x'],
    ['no actor', a, null],
    ['an empty actor', a, ''],
  ])('does not open with %s', async (_, tenant, actor) => {
    await expect(open(client, tenant, actor)).rejects.toMatchObject({ code: '22004' });
    await client.query('ROLLBACK');
  });

  it('does not open with a tenant that is no UUID', async () => {
    await expect(open(client, 'not-a-uuid')).rejects.toMatchObject({ code: '22P02' });
    await client.query('ROLLBACK');
  });

  it('does not open where a tenant is already set', async () => {
    await client.query(`BEGIN; SET LOCAL app.tenant_id = '${b}'`);
    const text = 'SELECT app.open_tenant_transaction($1, $2)';
    await expect(client.query(text, [a, 'x'])).rejects.toMatchObject({ code: REFUSED });
    await client.query('ROLLBACK');
  });
});

/**
 * The list of built-ins that run text may be incomplete. Here app_runtime may execute all of them,
 * as in a database without those revokes: the tenant must stay as it is.
 */
describe('with every query-from-text function open to app_runtime', () => {
  let client: pg.Client;
  const functions = SQL_TEXT_FUNCTIONS.map((name) => `pg_catalog.${name}`).join(', ');
  beforeAll(async () => {
    await superuser.query(`GRANT EXECUTE ON FUNCTION ${functions} TO app_runtime;
                           GRANT UPDATE ON pg_settings TO app_runtime`);
    client = await scratch.connect('app_runtime', 'pooler');
  });
  afterAll(async () => {
    await client.end();
  });

  it('they do run a query given as text', async () => {
    await open(client);
    const query = 'SELECT tenant_id FROM leak_sample';
    const { rows } = await client.query<{ x: string }>(
      "SELECT query_to_xml($1, true, false, '')::text AS x",
      [query],
    );
    expect(rows[0]?.x).toContain(a);
    expect(rows[0]?.x).not.toContain(b);
    await client.query('ROLLBACK');
  });

  it.each(attacks)('the tenant cannot be changed by %s', async (_, text, values) => {
    await open(client);
    const failed: unknown = await client.query(text, values).then(
      () => undefined,
      (error: unknown) => error,
    );
    // Refused inside the text it ran, no longer at the built-in itself.
    expect((failed as Error).message).not.toMatch(/function (query_to|ts_)|view pg_settings/);
    expect(failed).toMatchObject({
      code: expect.toBeOneOf([DENIED, REFUSED, '0A000', '42601', '22023', '42P11']) as unknown,
    });
    await client.query('ROLLBACK');
  });

  it('is changed once set_config is open as well: the control', async () => {
    await superuser.query(
      'GRANT EXECUTE ON FUNCTION set_config(text, text, boolean) TO app_runtime',
    );
    try {
      await open(client);
      await client.query("SELECT query_to_xml($1, true, false, '')", [SWITCH]);
      expect(await state(client)).toMatchObject({ tenant: b, owners: [b] });
      await client.query('ROLLBACK');
    } finally {
      await superuser.query(
        'REVOKE EXECUTE ON FUNCTION set_config(text, text, boolean) FROM app_runtime',
      );
    }
  });
});

describe('the opener', () => {
  it('is executable by app_runtime alone, beside its owner', async () => {
    const { rows } = await superuser.query(
      `SELECT r.rolname::text AS role FROM pg_roles r
       WHERE has_function_privilege(r.oid, $1, 'EXECUTE') AND NOT r.rolsuper ORDER BY 1`,
      [TENANT_OPENER],
    );
    expect(rows).toEqual([{ role: 'app_owner' }, { role: 'app_runtime' }]);
    for (const role of ['app_auth'] as const) {
      const client = await scratch.connect(role);
      await expect(open(client)).rejects.toMatchObject({ code: DENIED });
      await client.end();
    }
  });
});
