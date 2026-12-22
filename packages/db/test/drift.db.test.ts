/**
 * The bootstrap file run again on a database that has drifted. Whatever start-up says about the
 * remedy must be true: it names the file exactly where running it makes the application start.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/bootstrap/index.ts';
import { TENANT_OPENER } from '../src/role-assert.ts';
import { repositoryRoot, type ScratchDb } from '../src/test-support/index.ts';
import { configFor, createSampleDatabase } from './gate.ts';

const bootstrap = readFileSync(
  resolve(repositoryRoot, 'infra/compose/initdb/per-database/database.sql'),
  'utf8',
);

let scratch: ScratchDb;
let superuser: pg.Client;

beforeEach(async () => {
  scratch = await createSampleDatabase();
  superuser = await scratch.connect('superuser');
});

afterEach(async () => {
  await superuser.end();
  await scratch.drop();
});

/** Everything the file sets up, as the catalog has it; grants as text with their grantors. */
async function state(): Promise<unknown> {
  const { rows } = await superuser.query(
    `SELECT format('%s %s', p.oid::regprocedure, p.proowner::regrole) AS object,
            CASE WHEN n.nspname = 'app' THEN md5(pg_get_functiondef(p.oid)) END AS definition,
            (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(p.proacl) a) AS acl
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'app' OR p.proname IN ('set_config', 'query_to_xml', 'query_to_xmlschema',
       'query_to_xml_and_xmlschema', 'ts_stat', 'ts_rewrite', 'lo_creat', 'lo_create',
       'lo_from_bytea', 'lo_put', 'lowrite', 'lo_truncate', 'lo_truncate64')
     UNION ALL
     SELECT format('schema %s %s', nspname, nspowner::regrole), NULL,
            (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(nspacl) a)
     FROM pg_namespace WHERE nspname IN ('app', 'public')
     UNION ALL
     SELECT format('%s.%s', attrelid::regclass, attname), NULL, attacl::text[]
     FROM pg_attribute WHERE attrelid = 'pg_settings'::regclass AND attacl IS NOT NULL
     UNION ALL
     SELECT 'pg_settings', NULL, (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(relacl) a)
     FROM pg_class WHERE oid = 'pg_settings'::regclass
     UNION ALL
     SELECT 'database', NULL, (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(datacl) a)
     FROM pg_database WHERE datname = current_database()
     ORDER BY 1, 2`,
  );
  return rows;
}

/** The message of a refused start-up, or null when the application starts. */
async function startUp(): Promise<string | null> {
  try {
    await (await createDb(configFor(scratch.name, { via: 'direct' }))).close();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const NAMES_THE_FILE = 'database.sql to this database as a superuser';
const REPLACE = `CREATE OR REPLACE FUNCTION app.open_tenant_transaction(tenant uuid, actor text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`;
const SET_CONFIG = 'pg_catalog.set_config(text, text, boolean)';

describe('running the bootstrap file again', () => {
  it('changes nothing in a database as it should be', async () => {
    const before = await state();
    await superuser.query(bootstrap);
    expect(await state()).toEqual(before);
    expect(await startUp()).toBeNull();
  });

  /** `seen`: what start-up says before, or null where app_runtime cannot see it or need not. */
  it.each<[title: string, drift: string, seen: string | null]>([
    [
      'the opener granted to app_auth',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_auth`,
      'shared-function',
    ],
    [
      'the opener granted to PUBLIC',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO PUBLIC`,
      'shared-function',
    ],
    [
      'the opener granted with grant option',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_runtime WITH GRANT OPTION`,
      'function-grant-option',
    ],
    [
      'the opener passed on by app_runtime',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_runtime WITH GRANT OPTION;
       SET ROLE app_runtime; GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_auth; RESET ROLE`,
      'shared-function',
    ],
    [
      'the opener taken from app_runtime',
      `REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM app_runtime`,
      'missing-function',
    ],
    ['no opener', `DROP FUNCTION ${TENANT_OPENER}`, 'missing-function'],
    ['schema app owned by another role', 'ALTER SCHEMA app OWNER TO postgres', 'schema-owner'],
    ['CREATE on schema app', 'GRANT CREATE ON SCHEMA app TO app_runtime', 'create-in-app'],
    [
      'set_config granted to app_auth',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_auth`,
      'shared-set-config',
    ],
    [
      'set_config granted to app_runtime',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime`,
      'set-config-function',
    ],
    [
      'set_config granted to PUBLIC',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO PUBLIC`,
      'set-config-function',
    ],
    [
      'set_config passed on by app_owner',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_owner WITH GRANT OPTION;
       SET ROLE app_owner; GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_auth; RESET ROLE`,
      'shared-set-config',
    ],
    [
      'a query-from-text function granted to app_runtime',
      'GRANT EXECUTE ON FUNCTION ts_stat(text) TO app_runtime',
      'sql-text-function',
    ],
    [
      'UPDATE on pg_settings granted to app_runtime',
      'GRANT UPDATE (setting) ON pg_settings TO app_runtime',
      'settings-update',
    ],
    ['CREATE on schema public', 'GRANT CREATE ON SCHEMA public TO app_runtime', 'create-in-public'],
    ...(['CREATE', 'TEMPORARY'] as const).map((privilege): [string, string, string | null] => [
      `${privilege} on the database`,
      `DO $$ BEGIN
         EXECUTE format('GRANT ${privilege} ON DATABASE %I TO app_runtime', current_database());
       END $$`,
      privilege === 'CREATE' ? 'create-in-database' : null,
    ]),
    [
      'the large-object functions',
      `GRANT EXECUTE ON FUNCTION lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea),
         lo_put(oid, bigint, bytea), lowrite(integer, bytea), lo_truncate(integer, integer),
         lo_truncate64(integer, bigint) TO app_runtime`,
      null,
    ],
    ['an opener of another owner', `ALTER FUNCTION ${TENANT_OPENER} OWNER TO postgres`, null],
    [
      'an opener with the rights of its caller',
      `ALTER FUNCTION ${TENANT_OPENER} SECURITY INVOKER`,
      '"opener" failed: no transaction could be opened (SQLSTATE 42501)',
    ],
    ['an opener with another body', `${REPLACE} AS 'BEGIN END'`, '"opener"'],
    [
      'an opener with another configuration',
      `ALTER FUNCTION ${TENANT_OPENER} SET search_path = public`,
      null,
    ],
  ])('restores: %s', async (_, drift, seen) => {
    const pinned = await state();
    await superuser.query(drift);
    expect(await state()).not.toEqual(pinned);
    const message = await startUp();
    if (seen === null) expect(message).toBeNull();
    else expect(message).toContain(seen);

    await superuser.query(bootstrap);
    expect(await state()).toEqual(pinned);
    expect(await startUp()).toBeNull();
  });

  it.each<[string, string, boolean]>([
    ['drift the file repairs', `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime`, true],
    [
      'several of them',
      `DROP FUNCTION ${TENANT_OPENER}; GRANT UPDATE ON pg_settings TO PUBLIC`,
      true,
    ],
    [
      'an overload',
      `CREATE FUNCTION app.open_tenant_transaction(text, text) RETURNS int LANGUAGE sql RETURN 1`,
      false,
    ],
    [
      'an overload beside drift the file repairs',
      `CREATE FUNCTION app.open_tenant_transaction(text, text) RETURNS int LANGUAGE sql RETURN 1;
       GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime`,
      false,
    ],
    [
      'the opener granted to a role the file does not know',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO pg_monitor`,
      false,
    ],
  ])('is named by start-up only where it helps: %s', async (_, drift, helps) => {
    await superuser.query(drift);
    const message = await startUp();
    expect(message).not.toBeNull();
    expect(message?.includes(NAMES_THE_FILE)).toBe(helps);
    await superuser.query(bootstrap);
    // Not repaired: the start-up stays refused.
    expect((await startUp()) === null).toBe(helps);
  });

  it('fails loudly, and changes nothing, on an opener with other argument names', async () => {
    await superuser.query(`DROP FUNCTION ${TENANT_OPENER};
      ${REPLACE.replace('tenant uuid, actor text', 'a uuid, b text')} AS 'BEGIN END';
      GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_runtime;
      GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_auth`);
    const before = await state();
    await expect(superuser.query(bootstrap)).rejects.toThrow(
      'cannot change name of input parameter',
    );
    expect(await state()).toEqual(before);
    const message = await startUp();
    expect(message).not.toBeNull();
    await superuser.query(`DROP FUNCTION ${TENANT_OPENER}`);
    await superuser.query(bootstrap);
    expect(await startUp()).toBeNull();
  });
});
