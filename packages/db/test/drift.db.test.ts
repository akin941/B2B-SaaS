/**
 * The bootstrap file run again on a database that has drifted. Whatever start-up says about the
 * remedy must be true: it names the file exactly where running it makes the application start.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuthDb, createDb } from '../src/bootstrap/index.ts';
import { TENANT_OPENER, USER_OPENER } from '../src/role-assert.ts';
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
async function refusalOf(open: () => Promise<{ close(): Promise<void> }>): Promise<string | null> {
  try {
    await (await open()).close();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}
const startUp = () => refusalOf(() => createDb(configFor(scratch.name, { via: 'direct' })));
/** The same for the pool of the pre-login role. */
const authStartUp = () =>
  refusalOf(() => createAuthDb(configFor(scratch.name, { role: 'app_auth', via: 'direct' })));

const NAMES_THE_FILE = 'database.sql to this database as a superuser';
const REPLACE = `CREATE OR REPLACE FUNCTION app.open_tenant_transaction(tenant uuid, actor text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`;
const REPLACE_USER = `CREATE OR REPLACE FUNCTION app.open_user_transaction(user_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`;
const NOT_OPENED = '"opener" failed: no transaction could be opened (SQLSTATE 42501)';
const SET_CONFIG = 'pg_catalog.set_config(text, text, boolean)';

describe('running the bootstrap file again', () => {
  it('changes nothing in a database as it should be', async () => {
    const before = await state();
    await superuser.query(bootstrap);
    expect(await state()).toEqual(before);
    expect(await startUp()).toBeNull();
    expect(await authStartUp()).toBeNull();
  });

  /**
   * `seen`: what the start-up of app_runtime says before, and that of app_auth; null where the role
   * cannot see it or need not.
   */
  it.each<[title: string, drift: string, runtime: string | null, auth: string | null]>([
    // Each opener, with the other role as the one it is not for.
    ...(
      [
        ['tenant opener', TENANT_OPENER, 'app_runtime', 'app_auth', REPLACE],
        ['user opener', USER_OPENER, 'app_auth', 'app_runtime', REPLACE_USER],
      ] as const
    ).flatMap(([name, opener, holder, other, replace]) => {
      /** In the order of the two start-ups, whoever holds this opener. */
      const seen = (own: string | null, others: string | null) =>
        holder === 'app_runtime' ? ([own, others] as const) : ([others, own] as const);
      const rows: [string, string, readonly [string | null, string | null]][] = [
        [
          `granted to ${other}`,
          `GRANT EXECUTE ON FUNCTION ${opener} TO ${other}`,
          seen('shared-function', 'application-function'),
        ],
        [
          'granted to PUBLIC',
          `GRANT EXECUTE ON FUNCTION ${opener} TO PUBLIC`,
          seen('shared-function', 'application-function'),
        ],
        [
          'granted with grant option',
          `GRANT EXECUTE ON FUNCTION ${opener} TO ${holder} WITH GRANT OPTION`,
          seen('function-grant-option', null),
        ],
        [
          `passed on by ${holder}`,
          `GRANT EXECUTE ON FUNCTION ${opener} TO ${holder} WITH GRANT OPTION;
           SET ROLE ${holder}; GRANT EXECUTE ON FUNCTION ${opener} TO ${other}; RESET ROLE`,
          seen('shared-function', 'application-function'),
        ],
        [
          `taken from ${holder}`,
          `REVOKE EXECUTE ON FUNCTION ${opener} FROM ${holder}`,
          seen('missing-function', null),
        ],
        ['gone', `DROP FUNCTION ${opener}`, seen('missing-function', null)],
        ['of another owner', `ALTER FUNCTION ${opener} OWNER TO postgres`, seen(null, null)],
        [
          'with the rights of its caller',
          `ALTER FUNCTION ${opener} SECURITY INVOKER`,
          seen(NOT_OPENED, null),
        ],
        ['with another body', `${replace} AS 'BEGIN END'`, seen('"opener"', null)],
        [
          'with another configuration',
          `ALTER FUNCTION ${opener} SET search_path = public`,
          seen(null, null),
        ],
      ];
      return rows.map(
        ([title, drift, [runtime, auth]]): [string, string, string | null, string | null] => [
          `the ${name} ${title}`,
          drift,
          runtime,
          auth,
        ],
      );
    }),
    [
      'schema app owned by another role',
      'ALTER SCHEMA app OWNER TO postgres',
      'schema-owner',
      'schema-owner',
    ],
    [
      'USAGE on schema app taken from app_runtime',
      'REVOKE USAGE ON SCHEMA app FROM app_runtime',
      NOT_OPENED,
      null,
    ],
    [
      'USAGE on schema app taken from app_auth',
      'REVOKE USAGE ON SCHEMA app FROM app_auth',
      null,
      NOT_OPENED,
    ],
    [
      'USAGE on schema app with grant option',
      'GRANT USAGE ON SCHEMA app TO app_auth WITH GRANT OPTION',
      null,
      null,
    ],
    [
      'set_config granted to PUBLIC',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO PUBLIC`,
      'set-config-function',
      'set-config-function',
    ],
    [
      'set_config passed on by app_owner',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_owner WITH GRANT OPTION;
       SET ROLE app_owner; GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_auth; RESET ROLE`,
      'shared-set-config',
      'set-config-function',
    ],
    ...(['app_runtime', 'app_auth'] as const).flatMap((role) => {
      const own = (seen: string | null, other: string | null = null) =>
        role === 'app_runtime' ? ([seen, other] as const) : ([other, seen] as const);
      const rows: [string, string, readonly [string | null, string | null]][] = [
        ['CREATE on schema app', 'GRANT CREATE ON SCHEMA app TO $role', own('create-in-app')],
        [
          'set_config',
          `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO $role`,
          own('set-config-function', 'shared-set-config'),
        ],
        [
          'a query-from-text function',
          'GRANT EXECUTE ON FUNCTION ts_stat(text) TO $role',
          own('sql-text-function'),
        ],
        [
          'UPDATE on pg_settings',
          'GRANT UPDATE (setting) ON pg_settings TO $role',
          own('settings-update'),
        ],
        [
          'CREATE on schema public',
          'GRANT CREATE ON SCHEMA public TO $role',
          own('create-in-public'),
        ],
        ...(['CREATE', 'TEMPORARY'] as const).map((privilege): (typeof rows)[number] => [
          `${privilege} on the database`,
          `DO $$ BEGIN
             EXECUTE format('GRANT ${privilege} ON DATABASE %I TO $role', current_database());
           END $$`,
          own(privilege === 'CREATE' ? 'create-in-database' : null),
        ]),
        [
          'the large-object functions',
          `GRANT EXECUTE ON FUNCTION lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea),
             lo_put(oid, bigint, bytea), lowrite(integer, bytea), lo_truncate(integer, integer),
             lo_truncate64(integer, bigint) TO $role`,
          own(null),
        ],
      ];
      return rows.map(
        ([title, drift, [runtime, auth]]): [string, string, string | null, string | null] => [
          `${title} granted to ${role}`,
          drift.replaceAll('$role', role),
          runtime,
          auth,
        ],
      );
    }),
  ])('restores: %s', async (_, drift, runtime, auth) => {
    const pinned = await state();
    await superuser.query(drift);
    expect(await state()).not.toEqual(pinned);
    for (const [message, seen] of [
      [await startUp(), runtime],
      [await authStartUp(), auth],
    ] as const) {
      if (seen === null) expect(message).toBeNull();
      else expect(message).toContain(seen);
      // Except for CREATE, the remedy is named wherever the role check refuses.
      const named = message?.includes('check "role"') === true && !message.includes('create-in-');
      expect(message?.includes(NAMES_THE_FILE) ?? false).toBe(named);
    }

    await superuser.query(bootstrap);
    expect(await state()).toEqual(pinned);
    expect(await startUp()).toBeNull();
    expect(await authStartUp()).toBeNull();
  });

  it.each<[string, string, boolean, typeof startUp]>([
    [
      'drift the file repairs',
      `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime`,
      true,
      startUp,
    ],
    [
      'several of them',
      `DROP FUNCTION ${TENANT_OPENER}; GRANT UPDATE ON pg_settings TO PUBLIC`,
      true,
      startUp,
    ],
    [
      'an overload',
      `CREATE FUNCTION app.open_tenant_transaction(text, text) RETURNS int LANGUAGE sql RETURN 1`,
      false,
      startUp,
    ],
    [
      'an overload beside drift the file repairs',
      `CREATE FUNCTION app.open_tenant_transaction(text, text) RETURNS int LANGUAGE sql RETURN 1;
       GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime`,
      false,
      startUp,
    ],
    [
      'the opener granted to a role the file does not know',
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO pg_monitor`,
      false,
      startUp,
    ],
    [
      'the user opener gone and the tenant opener at app_auth',
      `DROP FUNCTION ${USER_OPENER}; GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_auth`,
      true,
      authStartUp,
    ],
    [
      'an overload of the user opener',
      `CREATE FUNCTION app.open_user_transaction(text) RETURNS int LANGUAGE sql RETURN 1`,
      false,
      authStartUp,
    ],
    [
      'the user opener granted to a role the file does not know',
      `GRANT EXECUTE ON FUNCTION ${USER_OPENER} TO pg_monitor`,
      false,
      authStartUp,
    ],
  ])('is named by start-up only where it helps: %s', async (_, drift, helps, start) => {
    await superuser.query(drift);
    const message = await start();
    expect(message).not.toBeNull();
    expect(message?.includes(NAMES_THE_FILE)).toBe(helps);
    await superuser.query(bootstrap);
    // Not repaired: the start-up stays refused.
    expect((await start()) === null).toBe(helps);
  });

  it('is not named for a pool that was given the role of the other', async () => {
    const swapped = [
      await refusalOf(() => createAuthDb(configFor(scratch.name, { via: 'direct' }))),
      await refusalOf(() => createDb(configFor(scratch.name, { role: 'app_auth', via: 'direct' }))),
    ];
    for (const message of swapped) {
      expect(message).toContain('missing-function');
      expect(message).toContain('application-function');
      expect(message).not.toContain(NAMES_THE_FILE);
    }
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
