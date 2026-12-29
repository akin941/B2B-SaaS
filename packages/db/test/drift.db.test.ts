/**
 * The bootstrap file run again on a database that has drifted. Whatever start-up says about the
 * remedy must be true: it names the file exactly where running it makes the application start.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuthDb, createDb, createQueueDatabase } from '../src/bootstrap/index.ts';
import { RESTRICTED_BUILTINS, TENANT_OPENER, USER_OPENER } from '../src/role-assert.ts';
import { repositoryRoot, type ScratchDb } from '../src/test-support/index.ts';
import { configFor, createRealDatabase, createSampleDatabase } from './gate.ts';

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
     WHERE n.nspname = 'app' OR p.proname ~ 'advisory_.*lock|_backend$|^pg_notify$|^pg_logical_emit'
        OR p.proname IN ('set_config', 'query_to_xml', 'query_to_xmlschema',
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
     UNION ALL
     SELECT format('defaults %s %s %s', defaclrole::regrole, defaclnamespace::regnamespace, defaclobjtype),
            NULL, (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(defaclacl) a)
     FROM pg_default_acl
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
/** One of each group of the closed list, none of them app_queue's; and two that are given back. */
const SESSION_LOCK = 'pg_advisory_lock(bigint)';
const XACT_LOCK = 'pg_advisory_xact_lock(bigint)';
const GROUPS = [
  ['session advisory locks', SESSION_LOCK],
  ['transaction advisory locks', 'pg_try_advisory_xact_lock(integer, integer)'],
  ['cancelling a session', 'pg_cancel_backend(integer)'],
  ['ending a session', 'pg_terminate_backend(integer, bigint)'],
  ['notifications', 'pg_notify(text, text)'],
  ['messages in the write-ahead log', 'pg_logical_emit_message(boolean, text, text, boolean)'],
] as const;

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
    // Both pools see what PUBLIC holds.
    ...GROUPS.map(([group, name]): [string, string, string, string] => [
      `${group} granted to PUBLIC`,
      `GRANT EXECUTE ON FUNCTION ${name} TO PUBLIC`,
      `restricted-function [${name}]`,
      `restricted-function [${name}]`,
    ]),
    [
      'TEMPORARY on the database granted to PUBLIC',
      `DO $$ BEGIN
         EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database());
       END $$`,
      'temporary-in-database',
      'temporary-in-database',
    ],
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
    // Neither role can see it; the next table would be open to app_auth.
    ...['', 'IN SCHEMA app'].flatMap((where) =>
      ['SELECT ON TABLES', 'USAGE ON SEQUENCES', 'EXECUTE ON FUNCTIONS'].map(
        (what): [string, string, null, null] => [
          `a default ${what} for app_auth ${where}`,
          `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner ${where} GRANT ${what} TO app_auth`,
          null,
          null,
        ],
      ),
    ),
    [
      'a default TRUNCATE for app_runtime',
      'ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app GRANT TRUNCATE ON TABLES TO app_runtime',
      null,
      null,
    ],
    ...(['app_runtime', 'app_auth'] as const).flatMap((role) => {
      const own = (seen: string | null, other: string | null = null) =>
        role === 'app_runtime' ? ([seen, other] as const) : ([other, seen] as const);
      const rows: [string, string, readonly [string | null, string | null]][] = [
        ['CREATE on schema app', 'GRANT CREATE ON SCHEMA app TO $role', own('create-in-app')],
        ...GROUPS.map(([group, name]): (typeof rows)[number] => [
          group,
          `GRANT EXECUTE ON FUNCTION ${name} TO $role`,
          own(`restricted-function [${name}]`),
        ]),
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
          own(privilege === 'CREATE' ? 'create-in-database' : 'temporary-in-database'),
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

  // Neither of the two gates need see these; app_queue has nothing here that it could start with.
  it.each([
    ['USAGE on schema app', 'GRANT USAGE ON SCHEMA app TO app_queue'],
    ['CREATE on schema app', 'GRANT CREATE ON SCHEMA app TO app_queue'],
    ['CREATE on schema public', 'GRANT CREATE ON SCHEMA public TO app_queue'],
    ['the tenant opener', `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_queue`],
    ...GROUPS.map(([group, name]) => [group, `GRANT EXECUTE ON FUNCTION ${name} TO app_queue`]),
    [
      'one of its own two locks with grant option',
      `GRANT EXECUTE ON FUNCTION ${XACT_LOCK} TO app_queue WITH GRANT OPTION`,
    ],
    [
      'one of its own two locks taken away',
      `REVOKE EXECUTE ON FUNCTION ${XACT_LOCK} FROM app_queue`,
    ],
    ['the user opener', `GRANT EXECUTE ON FUNCTION ${USER_OPENER} TO app_queue`],
    ['set_config', `GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_queue`],
    ['a query-from-text function', 'GRANT EXECUTE ON FUNCTION ts_stat(text) TO app_queue'],
    ['UPDATE on pg_settings', 'GRANT UPDATE (setting) ON pg_settings TO app_queue'],
    [
      'a large-object function',
      'GRANT EXECUTE ON FUNCTION lo_from_bytea(oid, bytea) TO app_queue WITH GRANT OPTION',
    ],
    ...['CREATE', 'TEMPORARY'].map((privilege) => [
      `${privilege} on the database`,
      `DO $$ BEGIN
         EXECUTE format('GRANT ${privilege} ON DATABASE %I TO app_queue', current_database());
       END $$`,
    ]),
    ...['', 'IN SCHEMA app'].flatMap((where) =>
      ['SELECT ON TABLES', 'USAGE ON SEQUENCES', 'EXECUTE ON FUNCTIONS'].map((what) => [
        `a default ${what} ${where}`,
        `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner ${where} GRANT ${what} TO app_queue`,
      ]),
    ),
  ])('takes back what app_queue was given: %s', async (_, drift = '') => {
    const pinned = await state();
    await superuser.query(drift);
    expect(await state()).not.toEqual(pinned);
    await superuser.query(bootstrap);
    expect(await state()).toEqual(pinned);
  });

  it.each([
    `REVOKE EXECUTE ON FUNCTION ${SESSION_LOCK} FROM app_owner`,
    'REVOKE EXECUTE ON FUNCTION pg_try_advisory_xact_lock(bigint) FROM app_owner',
    'GRANT EXECUTE ON FUNCTION pg_terminate_backend(integer, bigint) TO app_owner',
  ])('restores what app_owner holds: %s', async (drift) => {
    const pinned = await state();
    await superuser.query(drift);
    expect(await state()).not.toEqual(pinned);
    await superuser.query(bootstrap);
    expect(await state()).toEqual(pinned);
  });

  /** The database as PostgreSQL makes it: what every role could do before the file said otherwise. */
  it('is what takes the closed list from a database that has it from PUBLIC', async () => {
    await superuser.query(`GRANT EXECUTE ON FUNCTION ${RESTRICTED_BUILTINS.join(', ')} TO PUBLIC`);
    for (const message of [await startUp(), await authStartUp()]) {
      for (const name of RESTRICTED_BUILTINS) {
        expect(message).toContain(`restricted-function [${name}]`);
      }
      expect(message).toContain(NAMES_THE_FILE);
    }
    await superuser.query(bootstrap);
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

/** What the file cannot repair: tables and policies are the migrations'. */
describe('a table that has drifted', () => {
  let real: ScratchDb;
  let owner: pg.Client;
  beforeEach(async () => {
    real = await createRealDatabase();
    owner = await real.connect('app_owner');
  });
  afterEach(async () => {
    await owner.end();
    await real.drop();
  });
  const open = {
    runtime: () => refusalOf(() => createDb(configFor(real.name, { via: 'direct' }))),
    auth: () =>
      refusalOf(() => createAuthDb(configFor(real.name, { role: 'app_auth', via: 'direct' }))),
    queue: () =>
      refusalOf(() =>
        createQueueDatabase(configFor(real.name, { role: 'app_queue', via: 'direct' })),
      ),
  };

  it('is not one as the migrations leave it', async () => {
    const found = [await open.runtime(), await open.auth(), await open.queue()];
    expect(found).toEqual([null, null, null]);
  });

  const TABLES = ['app.membership', 'app.tenant', 'app.app_user'];
  it.each<[drift: string, runtime: string | null, auth: string | null]>([
    ...TABLES.map((name): [string, string, string] => {
      const seen = `rls-disabled [${name}]`;
      return [`ALTER TABLE ${name} DISABLE ROW LEVEL SECURITY`, seen, seen];
    }),
    ...TABLES.map((name): [string, string, string] => {
      const seen = `rls-not-forced [${name}]`;
      return [`ALTER TABLE ${name} NO FORCE ROW LEVEL SECURITY`, seen, seen];
    }),
    ...['app.membership', 'app.tenant'].map((name): [string, string, null] => [
      `ALTER POLICY tenant_isolation ON ${name} USING (true)`,
      `open-policy [tenant_isolation on ${name} for ALL]`,
      null,
    ]),
    [
      'ALTER POLICY tenant_isolation ON app.membership WITH CHECK (true)',
      'open-policy [tenant_isolation on app.membership for ALL]',
      null,
    ],
    [
      'ALTER POLICY tenant_members ON app.app_user USING (true)',
      'open-policy [tenant_members on app.app_user for SELECT]',
      null,
    ],
    [
      'CREATE POLICY extra ON app.membership FOR SELECT USING (true)',
      'open-policy [extra on app.membership for SELECT]',
      'open-policy [extra on app.membership for SELECT]',
    ],
    [
      'ALTER POLICY own_memberships ON app.membership USING (true)',
      null,
      'open-policy [own_memberships on app.membership for SELECT]',
    ],
    [
      'ALTER POLICY own_tenants ON app.tenant USING (true)',
      null,
      'open-policy [own_tenants on app.tenant for SELECT]',
    ],
    [
      'ALTER POLICY own_account ON app.app_user USING (true)',
      null,
      'open-policy [own_account on app.app_user for UPDATE]',
    ],
    // On the list for app_auth, and for nobody else.
    [
      'ALTER POLICY look_up ON app.app_user TO PUBLIC',
      'open-policy [look_up on app.app_user for SELECT]',
      null,
    ],
    // The name on the list for one command stands for no other.
    [
      'DROP POLICY look_up ON app.app_user; CREATE POLICY look_up ON app.app_user TO app_auth USING (true)',
      null,
      'open-policy [look_up on app.app_user for ALL]',
    ],
    // The pre-login role's alone: the other does not start any later for it.
    [
      'ALTER TABLE app.active_tenant DISABLE ROW LEVEL SECURITY',
      null,
      'rls-disabled [app.active_tenant]',
    ],
    [
      'ALTER TABLE app.active_tenant NO FORCE ROW LEVEL SECURITY',
      null,
      'rls-not-forced [app.active_tenant]',
    ],
    ...['USING (true)', 'WITH CHECK (true)'].map((change): [string, null, string] => [
      `ALTER POLICY own_active_tenant ON app.active_tenant ${change}`,
      null,
      'open-policy [own_active_tenant on app.active_tenant for ALL]',
    ]),
    ['CREATE TABLE app.fresh (id int)', 'rls-disabled [app.fresh]', null],
  ])('keeps the application from starting: %s', async (drift, runtime, auth) => {
    await owner.query(drift);
    for (const [message, seen] of [
      [await open.runtime(), runtime],
      [await open.auth(), auth],
    ] as const) {
      if (seen === null) expect(message).toBeNull();
      else {
        expect(message).toContain(seen);
        // Running the file again would not help, and the message must not say so.
        expect(message).not.toContain(NAMES_THE_FILE);
        expect(message).toContain('database.sql does not repair tables and policies');
      }
    }
    const admin = await real.connect('superuser');
    await admin.query(bootstrap);
    await admin.end();
    expect((await open.runtime()) === null).toBe(runtime === null);
    expect((await open.auth()) === null).toBe(auth === null);
  });

  it.each<[drift: string, seen: string]>([
    ['GRANT USAGE ON SCHEMA auth TO app_runtime', 'auth-schema-privilege [auth]'],
    ['GRANT USAGE ON SCHEMA auth TO PUBLIC', 'auth-schema-privilege [auth]'],
    ['GRANT CREATE ON SCHEMA auth TO app_runtime', 'auth-schema-privilege [auth]'],
    // Of no use without USAGE, and a step on the way all the same.
    ...['SELECT', 'SELECT ("id")', 'INSERT', 'UPDATE ("updatedAt")', 'DELETE', 'TRUNCATE'].map(
      (privilege): [string, string] => [
        `GRANT ${privilege} ON auth.session TO app_runtime`,
        'auth-schema-privilege [auth.session]',
      ],
    ),
    ['GRANT SELECT ON auth.account TO PUBLIC', 'auth-schema-privilege [auth.account]'],
    [
      'CREATE VIEW auth.peek AS SELECT "id" FROM auth."user"; GRANT SELECT ON auth.peek TO app_runtime',
      'auth-schema-privilege [auth.peek]',
    ],
    [
      'CREATE SEQUENCE auth.ids; GRANT USAGE ON SEQUENCE auth.ids TO app_runtime',
      'auth-schema-privilege [auth.ids]',
    ],
    [
      `CREATE FUNCTION auth.peek() RETURNS int LANGUAGE sql RETURN 1;
       GRANT EXECUTE ON FUNCTION auth.peek() TO app_runtime`,
      'application-function [auth.peek()]',
    ],
  ])('in schema auth keeps the tenant pool from starting: %s', async (drift, seen) => {
    await owner.query(drift);
    expect(await open.runtime()).toContain(seen);
  });

  type Pool = keyof typeof open;
  const JOBS = 'pgboss.job_common';
  it.each<[drift: string, pool: Pool, seen: string]>([
    // app_runtime adds a job, and that is all.
    ...['SELECT', 'SELECT (data)', 'UPDATE (data)', 'DELETE', 'TRUNCATE'].map(
      (privilege): [string, Pool, string] => [
        `GRANT ${privilege} ON ${JOBS} TO app_runtime`,
        'runtime',
        `queue-privilege [${privilege} on ${JOBS}]`,
      ],
    ),
    [
      `GRANT INSERT (state, priority, start_after) ON ${JOBS} TO app_runtime`,
      'runtime',
      `queue-privilege [INSERT (priority, state, start_after) on ${JOBS}]`,
    ],
    [`GRANT INSERT ON ${JOBS} TO app_runtime`, 'runtime', `queue-privilege [INSERT on ${JOBS}]`],
    [
      'GRANT SELECT (queued_count) ON pgboss.queue TO app_runtime',
      'runtime',
      'queue-privilege [SELECT (queued_count) on pgboss.queue]',
    ],
    // The two policies that hold a job to its tenant and to its queue.
    [
      `ALTER POLICY publish_own ON ${JOBS} WITH CHECK (true)`,
      'runtime',
      `open-policy [publish_own on ${JOBS} for INSERT]`,
    ],
    [
      `DROP POLICY publish_own ON ${JOBS}`,
      'runtime',
      `missing-policy [publish_own on ${JOBS} for INSERT]`,
    ],
    ...[
      `DROP POLICY publish_as_queue ON ${JOBS}`,
      `ALTER POLICY publish_as_queue ON ${JOBS} WITH CHECK (true)`,
      `ALTER POLICY publish_as_queue ON ${JOBS} TO app_queue`,
      `DROP POLICY publish_as_queue ON ${JOBS};
       CREATE POLICY publish_as_queue ON ${JOBS} FOR INSERT TO app_runtime
         WITH CHECK (policy = 'standard')`,
    ].map((drift): [string, Pool, string] => [
      drift,
      'runtime',
      `missing-policy [restrictive publish_as_queue on ${JOBS} for INSERT]`,
    ]),
    [
      `CREATE POLICY more ON ${JOBS} FOR INSERT TO PUBLIC WITH CHECK (true)`,
      'runtime',
      `open-policy [more on ${JOBS} for INSERT]`,
    ],
    ...(['runtime', 'queue'] as const).flatMap((pool): [string, Pool, string][] => [
      [`ALTER TABLE ${JOBS} DISABLE ROW LEVEL SECURITY`, pool, `rls-disabled [${JOBS}]`],
      [`ALTER TABLE ${JOBS} NO FORCE ROW LEVEL SECURITY`, pool, `rls-not-forced [${JOBS}]`],
    ]),
    [
      `CREATE POLICY more ON ${JOBS} TO app_queue USING (true)`,
      'queue',
      `open-policy [more on ${JOBS} for ALL]`,
    ],
    [
      'GRANT UPDATE ON pgboss.queue TO app_queue',
      'queue',
      'queue-privilege [UPDATE on pgboss.queue]',
    ],
    [
      'GRANT UPDATE (retry_limit) ON pgboss.queue TO app_queue',
      'queue',
      'queue-privilege [UPDATE (retry_limit) on pgboss.queue]',
    ],
    [
      'GRANT SELECT ON pgboss.job TO app_runtime',
      'runtime',
      'queue-privilege [SELECT on pgboss.job]',
    ],
    ['GRANT SELECT ON pgboss.job TO PUBLIC', 'runtime', 'queue-privilege [SELECT on pgboss.job]'],
    [
      'GRANT INSERT ON pgboss.queue TO app_runtime',
      'runtime',
      'queue-privilege [INSERT on pgboss.queue]',
    ],
    ['GRANT CREATE ON SCHEMA pgboss TO app_runtime', 'runtime', 'create-in-pgboss'],
    [
      'GRANT EXECUTE ON FUNCTION pgboss.create_queue(text, jsonb) TO app_runtime',
      'runtime',
      'application-function [pgboss.create_queue(text, jsonb)]',
    ],
    // app_auth has no business there.
    ['GRANT USAGE ON SCHEMA pgboss TO app_auth', 'auth', 'pgboss-schema-privilege [pgboss]'],
    [`GRANT SELECT ON ${JOBS} TO app_auth`, 'auth', `pgboss-schema-privilege [${JOBS}]`],
    // app_queue has none anywhere else, and in the queue what the library needs.
    ['GRANT USAGE ON SCHEMA app TO app_queue', 'queue', 'app-schema-privilege [app]'],
    ['GRANT USAGE ON SCHEMA app TO PUBLIC', 'queue', 'app-schema-privilege [app]'],
    [
      'GRANT SELECT (status) ON app.membership TO app_queue',
      'queue',
      'app-schema-privilege [app.membership]',
    ],
    ['GRANT USAGE ON SCHEMA auth TO app_queue', 'queue', 'auth-schema-privilege [auth]'],
    ['GRANT SELECT ON auth.session TO app_queue', 'queue', 'auth-schema-privilege [auth.session]'],
    [
      `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_queue`,
      'queue',
      `application-function [${TENANT_OPENER}]`,
    ],
    [`GRANT TRUNCATE ON ${JOBS} TO app_queue`, 'queue', `queue-privilege [TRUNCATE on ${JOBS}]`],
    [
      'GRANT INSERT ON pgboss.queue TO app_queue',
      'queue',
      'queue-privilege [INSERT on pgboss.queue]',
    ],
    ['GRANT CREATE ON SCHEMA pgboss TO app_queue', 'queue', 'create-in-pgboss'],
    [
      'REVOKE EXECUTE ON FUNCTION pgboss.job_now() FROM app_queue',
      'queue',
      'missing-function [pgboss.job_now()]',
    ],
    [
      'GRANT EXECUTE ON FUNCTION pgboss.job_now() TO app_runtime',
      'queue',
      'shared-function [pgboss.job_now() to app_runtime]',
    ],
  ])('at the job queue keeps the pool from starting: %s', async (drift, pool, seen) => {
    await owner.query(drift);
    expect(await open[pool]()).toContain(seen);
  });

  it.each(GROUPS)('at the job queue the pool does not start with %s', async (_, name) => {
    const admin = await real.connect('superuser');
    await admin.query(`GRANT EXECUTE ON FUNCTION ${name} TO app_queue`);
    expect(await open.queue()).toContain(`restricted-function [${name}]`);
    expect(await open.queue()).toContain(NAMES_THE_FILE);
    await admin.query(bootstrap);
    await admin.end();
    expect(await open.queue()).toBeNull();
  });

  it('at the job queue the pool does not start with TEMPORARY on the database', async () => {
    const admin = await real.connect('superuser');
    await admin.query(`GRANT TEMPORARY ON DATABASE ${real.name} TO app_queue`);
    expect(await open.queue()).toContain('temporary-in-database');
    expect(await open.queue()).toContain(NAMES_THE_FILE);
    await admin.query(bootstrap);
    await admin.end();
    expect(await open.queue()).toBeNull();
  });

  it('is not the business of the pre-login role in schema auth', async () => {
    // Its own privileges there are the leak gate's: start-up does not compare them (ADR-0026).
    await owner.query('GRANT UPDATE ON auth.session TO app_auth');
    expect([await open.runtime(), await open.auth()]).toEqual([null, null]);
  });

  it('stands beside what the file repairs, and each remedy is for its own part', async () => {
    const admin = await real.connect('superuser');
    await admin.query(`GRANT EXECUTE ON FUNCTION ${SET_CONFIG} TO app_runtime;
                       ALTER TABLE app.membership DISABLE ROW LEVEL SECURITY`);
    await admin.end();
    const message = await open.runtime();
    expect(message).toContain('set-config-function');
    expect(message).toContain('rls-disabled [app.membership]');
    expect(message).toContain('database.sql does not repair tables and policies');
    expect(message).not.toContain(NAMES_THE_FILE);
  });
});
