import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  RuntimeRoleError,
  type RoleViolation,
} from '../src/bootstrap/index.ts';
import {
  PRE_LOGIN_OPEN_POLICIES,
  QUEUE_CLOCK,
  RESTRICTED_BUILTINS,
  SQL_TEXT_FUNCTIONS,
  TENANT_LOCK,
  TENANT_OPENER,
  USER_OPENER,
} from '../src/role-assert.ts';
import { createScratchDatabase, repositoryRoot } from '../src/test-support/index.ts';
import { connect, connectAs, password, prefix } from './database.ts';

const run = prefix();
const secret = randomBytes(24).toString('hex');
const SET_CONFIG_PUBLIC = 'set_config(text, text, boolean) to PUBLIC';
/** Statements that undo what the tests created, run last first. */
const cleanups: string[] = [];
let admin: pg.Client;

/** A superuser session whose statements, some of which carry a password, are never logged. */
async function connectAdmin(): Promise<pg.Client> {
  const client = await connect('postgres');
  await client.query("SET log_statement = 'none'");
  await client.query("SET log_min_error_statement = 'panic'");
  return client;
}

/**
 * Exactly one role holds what app_runtime holds: a second one is a violation for the first. The
 * tenant lock is there where this database was migrated, and then moves with the opener.
 */
let holder = 'app_runtime';
async function giveOpenerTo(role: string): Promise<void> {
  if (role === holder) return;
  const { rows } = await admin.query<{ there: boolean }>(
    'SELECT to_regprocedure($1) IS NOT NULL AS there',
    [TENANT_LOCK],
  );
  const held = rows[0]?.there ? [TENANT_OPENER, TENANT_LOCK] : [TENANT_OPENER];
  for (const name of held) {
    await admin.query(`REVOKE EXECUTE ON FUNCTION ${name} FROM ${holder};
                       GRANT EXECUTE ON FUNCTION ${name} TO ${role}`);
  }
  holder = role;
}

beforeAll(async () => {
  admin = await connectAdmin();
});

afterEach(async () => {
  await giveOpenerTo('app_runtime');
});

afterAll(async () => {
  const failures: unknown[] = [];
  for (const statement of cleanups.reverse()) {
    await admin.query(statement).catch((error: unknown) => failures.push(error));
  }
  await admin.end();
  expect(failures).toEqual([]);
});

async function temporaryRole(suffix: string, options = ''): Promise<string> {
  const role = `${run}_${suffix}`;
  await admin.query(`CREATE ROLE ${role} LOGIN ${options} PASSWORD '${secret}'`);
  cleanups.push(`DROP ROLE ${role}`, `DROP OWNED BY ${role}`);
  // Like app_runtime: without it every case would also report the missing opener.
  await giveOpenerTo(role);
  return role;
}

async function violationsOf(
  client: pg.Client,
  allowedRoleSettings: string[] = [],
): Promise<readonly RoleViolation[]> {
  try {
    await assertRuntimeRole(client, allowedRoleSettings);
    return [];
  } catch (error) {
    if (error instanceof RuntimeRoleError) return error.violations;
    throw error;
  }
}

async function violationsOfLogin(
  user: string,
  options: { database?: string; allowedRoleSettings?: string[] } = {},
): Promise<readonly RoleViolation[]> {
  const { database, allowedRoleSettings } = options;
  const client = await connectAs({ user, password: secret, ...(database && { database }) });
  try {
    return await violationsOf(client, allowedRoleSettings);
  } finally {
    await client.end();
  }
}

/** A table with row-level security in force: without it that would be reported as well. */
const protectedTable = (name: string, columns: string): string =>
  `CREATE TABLE ${name} (${columns});
   ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${name} FORCE ROW LEVEL SECURITY`;

/** A database of the test's own, without the application schema. */
async function temporaryDatabase(suffix: string, owner = 'postgres'): Promise<string> {
  const database = `${run}_${suffix}`;
  await admin.query(`CREATE DATABASE ${database} OWNER ${owner}`);
  cleanups.push(`DROP DATABASE ${database} WITH (FORCE)`);
  return database;
}

describe('assertRuntimeRole passes', () => {
  it.each([
    ['app_runtime', false],
    ['app_runtime', true],
    ['app_auth', false],
    ['app_auth', true],
  ] as const)('%s (pooled: %s)', async (role, pooled) => {
    const client = await connect(role, { pooled });
    try {
      const [own, other] =
        role === 'app_auth' ? [USER_OPENER, TENANT_OPENER] : [TENANT_OPENER, USER_OPENER];
      // Whether or not the migrations were applied to this database.
      const open = role === 'app_auth' ? PRE_LOGIN_OPEN_POLICIES : [];
      await expect(assertRuntimeRole(client, [], [own], open)).resolves.toBeUndefined();
      // As the other role it fails twice over.
      const refused = assertRuntimeRole(client, [], [other]);
      await expect(refused).rejects.toThrow(`missing-function [${other}]`);
      await expect(refused).rejects.toThrow(`application-function [${own}]`);
    } finally {
      await client.end();
    }
  });
});

describe('no role passes for another', () => {
  const FUNCTIONS = { app_runtime: TENANT_OPENER, app_auth: USER_OPENER, app_queue: QUEUE_CLOCK };
  const roles = Object.keys(FUNCTIONS) as (keyof typeof FUNCTIONS)[];
  it.each(
    roles.flatMap((role) => roles.filter((as) => as !== role).map((as) => [role, as] as const)),
  )('%s as %s', async (role, as) => {
    const client = await connect(role);
    try {
      await expect(assertRuntimeRole(client, [], [FUNCTIONS[as]])).rejects.toThrow(
        `missing-function [${FUNCTIONS[as]}]`,
      );
    } finally {
      await client.end();
    }
  });
});

describe('the open policies of app_auth, on the real tables', () => {
  const APPEND = 'append on app.platform_audit_event for INSERT';

  it('refuses start-up without each of them on the list, and names it', async () => {
    const scratch = await createScratchDatabase({
      migrationRoots: ['platform', 'audit', 'organization', 'identity'].map((name) =>
        resolve(repositoryRoot, 'packages', name, 'migrations'),
      ),
    });
    const client = await scratch.connect('app_auth');
    try {
      const check = (open: readonly string[]) => assertRuntimeRole(client, [], [USER_OPENER], open);
      await expect(check(PRE_LOGIN_OPEN_POLICIES)).resolves.toBeUndefined();
      expect(PRE_LOGIN_OPEN_POLICIES).toContain(APPEND);
      for (const policy of PRE_LOGIN_OPEN_POLICIES) {
        const without = PRE_LOGIN_OPEN_POLICIES.filter((name) => name !== policy);
        await expect(check(without)).rejects.toThrow(`open-policy [${policy}]`);
      }
    } finally {
      await client.end();
      await scratch.drop();
    }
  });
});

describe('assertRuntimeRole ignores settings that never apply to the session', () => {
  it('of another role in this database', async () => {
    const other = await temporaryRole('other_role');
    const role = await temporaryRole('bystander');
    await admin.query(`ALTER ROLE ${other} IN DATABASE aibos SET lock_timeout = '5000'`);
    expect(await violationsOfLogin(role)).toEqual([]);
  });

  it('of this role in another database', async () => {
    const role = await temporaryRole('elsewhere');
    const database = await temporaryDatabase('elsewhere_db');
    await admin.query(`ALTER ROLE ${role} IN DATABASE ${database} SET lock_timeout = '5000'`);
    expect(await violationsOfLogin(role)).toEqual([]);
  });
});

describe('assertRuntimeRole fails', () => {
  it('for app_owner, which owns the application schema', async () => {
    const client = await connect('app_owner');
    try {
      await expect(assertRuntimeRole(client)).rejects.toThrow(/"app_owner".*owns-schema/);
      expect(await violationsOf(client)).toContainEqual({
        property: 'owns-schema',
        role: 'app_owner',
      });
    } finally {
      await client.end();
    }
  });

  it('for the bootstrap superuser', async () => {
    await expect(assertRuntimeRole(admin)).rejects.toThrow(RuntimeRoleError);
    expect((await violationsOf(admin)).map((v) => v.property)).toEqual(
      expect.arrayContaining(['superuser', 'bypassrls', 'createrole', 'createdb', 'replication']),
    );
  });

  it('for a direct member of app_owner', async () => {
    const role = await temporaryRole('direct', 'NOINHERIT');
    await admin.query(`GRANT app_owner TO ${role}`);
    expect(await violationsOfLogin(role)).toContainEqual({
      property: 'owns-schema',
      role: 'app_owner',
    });
  });

  it('for an indirect member of app_owner', async () => {
    const middle = await temporaryRole('middle', 'NOINHERIT');
    const member = await temporaryRole('indirect', 'NOINHERIT');
    await admin.query(`GRANT app_owner TO ${middle}`);
    await admin.query(`GRANT ${middle} TO ${member} WITH INHERIT FALSE, SET FALSE`);
    expect(await violationsOfLogin(member)).toContainEqual({
      property: 'owns-schema',
      role: 'app_owner',
    });
  });

  // In a database of its own: a superuser holds every privilege on whatever tables the shared one has.
  it('for a role with SUPERUSER, and names everything that implies', async () => {
    const role = await temporaryRole('superuser', 'SUPERUSER');
    const scratch = await createScratchDatabase();
    const boss = await scratch.connect('superuser');
    let violations: readonly RoleViolation[];
    try {
      await boss.query(`REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM app_runtime`);
      violations = await violationsOfLogin(role, { database: scratch.name });
    } finally {
      await boss.end();
      await scratch.drop();
    }
    expect(violations.map((v) => v.property).sort()).toEqual([
      // The opener of the other role.
      'application-function',
      'authid-read',
      'create-in-app',
      'create-in-database',
      'create-in-public',
      'function-grant-option',
      ...Array<string>(RESTRICTED_BUILTINS.length).fill('restricted-function'),
      'server-file-function',
      'set-config-function',
      'settings-update',
      ...Array<string>(6).fill('sql-text-function'),
      'superuser',
      'temporary-in-database',
    ]);
  });

  it.each([
    ['BYPASSRLS', 'bypassrls'],
    ['CREATEROLE', 'createrole'],
    ['CREATEDB', 'createdb'],
    ['REPLICATION', 'replication'],
  ])('for a role with %s, and names exactly that', async (attribute, property) => {
    const role = await temporaryRole(property, attribute);
    expect(await violationsOfLogin(role)).toEqual([{ property, role }]);
  });

  it.each([
    ['owns-relation', 'TABLE', '(id int)'],
    ['owns-relation', 'SEQUENCE', ''],
    ['owns-function', 'FUNCTION', '() RETURNS int LANGUAGE sql RETURN 1'],
  ])('for %s: a %s in the application schema', async (property, kind, definition) => {
    const suffix = `owner_${kind.toLowerCase()}`;
    const role = await temporaryRole(suffix);
    const object = `app.${run}_${suffix}`;
    cleanups.push(`DROP ${kind} IF EXISTS ${object}`);
    await admin.query(`CREATE ${kind} ${object}${definition}`);
    // The superuser's functions are open to PUBLIC: the other cases must not see this one.
    if (kind === 'FUNCTION') await admin.query(`REVOKE EXECUTE ON FUNCTION ${object} FROM PUBLIC`);
    await admin.query(`ALTER ${kind} ${object} OWNER TO ${role}`);
    const violations = await violationsOfLogin(role);
    expect(violations).toContainEqual({ property, role });
    expect(violations).toContainEqual({ property: 'owns-object', role });
  });

  it.each([
    ['TRUNCATE', 'truncate-privilege'],
    ['TRIGGER', 'trigger-privilege'],
    ['REFERENCES', 'references-privilege'],
    ['REFERENCES (id)', 'references-privilege'],
    ['MAINTAIN', 'maintain-privilege'],
  ])('for %s on a relation in the application schema', async (privilege, property) => {
    const suffix = privilege.toLowerCase().replace(/\W+/g, '_');
    const role = await temporaryRole(suffix);
    const table = `app.${run}_${suffix}`;
    cleanups.push(`DROP TABLE IF EXISTS ${table}`);
    await admin.query(protectedTable(table, 'id int PRIMARY KEY'));
    await admin.query(`GRANT ${privilege} ON ${table} TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property, role }]);
  });

  it('for a privilege app_runtime holds only through PUBLIC', async () => {
    const table = `app.${run}_public_grant`;
    cleanups.push(`DROP TABLE IF EXISTS ${table}`);
    await admin.query(protectedTable(table, 'id int'));
    await admin.query(`GRANT TRUNCATE ON ${table} TO PUBLIC`);
    const client = await connect('app_runtime');
    try {
      expect(await violationsOf(client)).toEqual([
        { property: 'truncate-privilege', role: 'app_runtime' },
      ]);
    } finally {
      await client.end();
      await admin.query(`DROP TABLE ${table}`);
    }
  });

  it.each([
    ['create-in-app', 'CREATE ON SCHEMA app'],
    ['create-in-public', 'CREATE ON SCHEMA public'],
    ['create-in-database', 'CREATE ON DATABASE aibos'],
    ['temporary-in-database', 'TEMPORARY ON DATABASE aibos'],
    ['parameter-privilege', 'SET ON PARAMETER session_replication_role'],
    ['server-file-function', 'EXECUTE ON FUNCTION pg_read_file(text)'],
    ['server-file-function', 'EXECUTE ON FUNCTION pg_read_binary_file(text)'],
    ['server-file-function', 'EXECUTE ON FUNCTION pg_ls_dir(text)'],
    ['server-file-function', 'EXECUTE ON FUNCTION pg_stat_file(text)'],
    ['server-file-function', 'EXECUTE ON FUNCTION lo_import(text)'],
    ['server-file-function', 'EXECUTE ON FUNCTION lo_export(oid, text)'],
    ['authid-read', 'SELECT ON pg_authid'],
    ['authid-read', 'SELECT (rolpassword) ON pg_authid'],
  ])('for %s: GRANT %s', async (property, grant) => {
    const role = await temporaryRole(`grant${String(cleanups.length)}`);
    await admin.query(`GRANT ${grant} TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property, role }]);
  });

  // A database that did not run our bootstrap still has these grants to PUBLIC.
  it.each<[Pick<RoleViolation, 'property' | 'detail'>, string]>([
    [{ property: 'set-config-function' }, 'EXECUTE ON FUNCTION set_config(text, text, boolean)'],
    [{ property: 'settings-update' }, 'UPDATE ON pg_settings'],
    [{ property: 'settings-update' }, 'UPDATE (setting) ON pg_settings'],
    ...SQL_TEXT_FUNCTIONS.map((detail): [Pick<RoleViolation, 'property' | 'detail'>, string] => [
      { property: 'sql-text-function', detail },
      `EXECUTE ON FUNCTION ${detail}`,
    ]),
  ])('for %o: GRANT %s, to the role or to PUBLIC', async (violation, grant) => {
    const role = await temporaryRole(`grant${String(cleanups.length)}`);
    expect(await violationsOfLogin(role)).toEqual([]);
    for (const grantee of [role, 'PUBLIC']) {
      await admin.query(`GRANT ${grant} TO ${grantee}`);
      try {
        // Whoever else can call it can change a setting too.
        const open = violation.property === 'set-config-function' && grantee === 'PUBLIC';
        expect(await violationsOfLogin(role)).toEqual([
          { role, ...violation },
          ...(open ? [{ property: 'shared-set-config', role, detail: SET_CONFIG_PUBLIC }] : []),
        ]);
      } finally {
        await admin.query(`REVOKE ${grant} FROM ${grantee}`);
      }
    }
  });

  // One red case for each: the closed list, whatever group, to the role or to PUBLIC.
  it.each(RESTRICTED_BUILTINS)(
    'for a restricted built-in: GRANT EXECUTE ON %s, to the role or to PUBLIC',
    async (detail) => {
      const role = await temporaryRole(`builtin${String(cleanups.length)}`);
      expect(await violationsOfLogin(role)).toEqual([]);
      for (const grantee of [role, 'PUBLIC']) {
        await admin.query(`GRANT EXECUTE ON FUNCTION ${detail} TO ${grantee}`);
        try {
          expect(await violationsOfLogin(role)).toEqual([
            { property: 'restricted-function', role, detail },
          ]);
        } finally {
          await admin.query(`REVOKE EXECUTE ON FUNCTION ${detail} FROM ${grantee}`);
        }
      }
    },
  );

  it('for an opener or set_config that another role holds, and for a grant option', async () => {
    const role = await temporaryRole('alone');
    const cases = [
      [`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_auth`, 'shared-function', ' to app_auth'],
      [`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO PUBLIC`, 'shared-function', ' to PUBLIC'],
      [
        `GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO ${role} WITH GRANT OPTION`,
        'function-grant-option',
        '',
      ],
    ] as const;
    for (const [grant, property, to] of cases) {
      expect(await violationsOfLogin(role)).toEqual([]);
      await admin.query(grant);
      expect(await violationsOfLogin(role)).toEqual([
        { property, role, detail: `${TENANT_OPENER}${to}` },
      ]);
      await admin.query(
        `REVOKE ALL ON FUNCTION ${TENANT_OPENER} FROM PUBLIC, app_auth, ${role};
         GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO ${role}`,
      );
    }
    const set = 'set_config(text, text, boolean)';
    await admin.query(`GRANT EXECUTE ON FUNCTION ${set} TO app_auth`);
    try {
      expect(await violationsOfLogin(role)).toEqual([
        { property: 'shared-set-config', role, detail: `${set} to app_auth` },
      ]);
    } finally {
      await admin.query(`REVOKE EXECUTE ON FUNCTION ${set} FROM app_auth`);
    }
  });

  it('for a role that holds both openers, whichever pool it is meant for', async () => {
    const role = await temporaryRole('both');
    await admin.query(`GRANT EXECUTE ON FUNCTION ${USER_OPENER} TO ${role}`);
    const client = await connectAs({ user: role, password: secret });
    try {
      for (const [own, other] of [
        [TENANT_OPENER, USER_OPENER],
        [USER_OPENER, TENANT_OPENER],
      ] as const) {
        await expect(assertRuntimeRole(client, [], [own])).rejects.toThrow(
          `application-function [${other}]`,
        );
      }
    } finally {
      await client.end();
      await admin.query(`REVOKE EXECUTE ON FUNCTION ${USER_OPENER} FROM ${role}`);
    }
  });

  it('for an application schema that is not app_owner’s', async () => {
    const role = await temporaryRole('schema_owner');
    await admin.query('ALTER SCHEMA app OWNER TO postgres');
    try {
      expect(await violationsOfLogin(role)).toEqual([
        { property: 'schema-owner', role, detail: 'postgres' },
      ]);
    } finally {
      await admin.query('ALTER SCHEMA app OWNER TO app_owner');
    }
  });

  it('for a missing opener, and for any other function outside pg_catalog', async () => {
    const role = await temporaryRole('functions');
    await admin.query(`REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM ${role}`);
    expect(await violationsOfLogin(role)).toEqual([
      { property: 'missing-function', role, detail: TENANT_OPENER },
    ]);
    await admin.query(`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO ${role}`);
    for (const schema of ['app', 'public']) {
      const other = `${schema}.${run}_other(integer, text)`;
      cleanups.push(`DROP FUNCTION IF EXISTS ${other}`);
      await admin.query(`CREATE FUNCTION ${other} RETURNS int LANGUAGE sql RETURN 1`);
      expect(await violationsOfLogin(role)).toEqual([
        { property: 'application-function', role, detail: other },
      ]);
      await admin.query(
        `REVOKE EXECUTE ON FUNCTION ${other} FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${other} TO ${role}`,
      );
      const client = await connectAs({ user: role, password: secret });
      try {
        await expect(
          assertRuntimeRole(client, [], [TENANT_OPENER, other]),
        ).resolves.toBeUndefined();
        // Exactly these: a list that leaves the opener out does not hide it.
        await expect(assertRuntimeRole(client, [], [other])).rejects.toThrow(
          `application-function [${TENANT_OPENER}]`,
        );
      } finally {
        await client.end();
      }
      await admin.query(`DROP FUNCTION ${other}`);
    }
  });

  it('for a parameter granted to PUBLIC', async () => {
    const role = await temporaryRole('parameter_public');
    await admin.query('GRANT SET ON PARAMETER session_replication_role TO PUBLIC');
    try {
      expect(await violationsOfLogin(role)).toEqual([{ property: 'parameter-privilege', role }]);
    } finally {
      await admin.query('REVOKE SET ON PARAMETER session_replication_role FROM PUBLIC');
    }
  });

  // The tables themselves; the drift tests have the same on the real ones.
  it('for a table it can touch without row-level security in force, or open to everyone', async () => {
    const role = await temporaryRole('table');
    const table = `app.${run}_table`;
    cleanups.push(`DROP TABLE IF EXISTS ${table}`);
    await admin.query(`CREATE TABLE ${table} (id int, note text)`);
    // Nothing it could do with it: not its problem.
    expect(await violationsOfLogin(role)).toEqual([]);
    const report = (property: RoleViolation['property'], detail = table) => [
      { property, role, detail },
    ];
    for (const privilege of ['SELECT (id)', 'INSERT', 'UPDATE (note)', 'DELETE']) {
      await admin.query(`GRANT ${privilege} ON ${table} TO ${role}`);
      expect(await violationsOfLogin(role), privilege).toEqual(report('rls-disabled'));
      await admin.query(`REVOKE ALL ON ${table} FROM ${role}`);
    }
    await admin.query(`GRANT SELECT ON ${table} TO PUBLIC;
                       ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    expect(await violationsOfLogin(role)).toEqual(report('rls-not-forced'));
    await admin.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    expect(await violationsOfLogin(role)).toEqual([]);

    const name = `open on ${table} for SELECT`;
    await admin.query(`CREATE POLICY open ON ${table} FOR SELECT TO ${role} USING (true)`);
    expect(await violationsOfLogin(role)).toEqual(report('open-policy', name));
    const client = await connectAs({ user: role, password: secret });
    try {
      await expect(assertRuntimeRole(client, [], [TENANT_OPENER], [name])).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
    // One of another role, and one that only narrows, open nothing for it.
    await admin.query(`ALTER POLICY open ON ${table} TO app_owner;
      CREATE POLICY narrow ON ${table} AS RESTRICTIVE FOR SELECT TO ${role} USING (true)`);
    expect(await violationsOfLogin(role)).toEqual([]);
    await admin.query(`DROP TABLE ${table}`);
  });

  it('for the owner of the current database', async () => {
    const role = await temporaryRole('database_owner');
    const database = await temporaryDatabase('owned', role);
    const violations = await violationsOfLogin(role, { database });
    expect(violations).toContainEqual({ property: 'owns-database', role });
    expect(violations).toContainEqual({ property: 'create-in-database', role });
  });

  it('for the owner of a schema and a table outside the application schema', async () => {
    const role = await temporaryRole('outside');
    const schema = `${run}_outside`;
    cleanups.push(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(`CREATE SCHEMA ${schema} CREATE TABLE item (id int)`);
    await admin.query(`ALTER TABLE ${schema}.item OWNER TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property: 'owns-object', role }]);
  });

  it('for the owner of a domain in the application schema', async () => {
    const role = await temporaryRole('domain_owner');
    const domain = `app.${run}_domain`;
    cleanups.push(`DROP DOMAIN IF EXISTS ${domain}`);
    await admin.query(`CREATE DOMAIN ${domain} AS int`);
    await admin.query(`ALTER DOMAIN ${domain} OWNER TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property: 'owns-object', role }]);
  });

  it('for the owner of a large object', async () => {
    const role = await temporaryRole('blob_owner');
    const [row] = (await admin.query<{ oid: number }>('SELECT lo_create(0) AS oid')).rows;
    const oid = String(row?.oid);
    cleanups.push(`SELECT lo_unlink(oid) FROM pg_largeobject_metadata WHERE oid = ${oid}`);
    await admin.query(`ALTER LARGE OBJECT ${oid} OWNER TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property: 'owns-object', role }]);
  });

  it('for a setting stored on the role, unless the caller allows that exact value', async () => {
    const role = await temporaryRole('setting');
    await admin.query(`ALTER ROLE ${role} SET lock_timeout = '5000'`);
    const violation = { property: 'role-setting', role, detail: 'lock_timeout' };
    expect(await violationsOfLogin(role)).toEqual([violation]);
    expect(await violationsOfLogin(role, { allowedRoleSettings: ['lock_timeout=1'] })).toEqual([
      violation,
    ]);
    expect(await violationsOfLogin(role, { allowedRoleSettings: ['lock_timeout=5000'] })).toEqual(
      [],
    );
  });

  it.each([
    ['[null]', [null]],
    ['null', null],
    ['[undefined]', [undefined]],
    ["['x', undefined]", ['x', undefined]],
    ["['app.tenant_id=B']", ['app.tenant_id=B']],
    ["['row_security=off']", ['row_security=off']],
  ])('for a planted setting when allowedRoleSettings is %s', async (_name, allowed) => {
    const role = await temporaryRole(`option${String(cleanups.length)}`);
    await admin.query(`ALTER ROLE ${role} SET app.tenant_id = 'B'`);
    await admin.query(`ALTER ROLE ${role} SET row_security = 'off'`);
    const client = await connectAs({ user: role, password: secret });
    try {
      await expect(assertRuntimeRole(client, allowed as unknown as string[])).rejects.toThrow(
        AllowedRoleSettingsError,
      );
    } finally {
      await client.end();
    }
  });

  it('for a setting stored for all roles', async () => {
    const role = await temporaryRole('all_roles');
    await admin.query("ALTER ROLE ALL SET lock_timeout = '5000'");
    try {
      expect(await violationsOfLogin(role)).toEqual([
        { property: 'role-setting', role, detail: 'lock_timeout' },
      ]);
    } finally {
      await admin.query('ALTER ROLE ALL RESET lock_timeout');
    }
  });

  it('for a setting stored on the current database', async () => {
    const role = await temporaryRole('database_setting');
    await admin.query(`ALTER DATABASE aibos SET app.${run} = 'planted'`);
    try {
      expect(await violationsOfLogin(role)).toEqual([
        { property: 'role-setting', role, detail: `app.${run}` },
      ]);
    } finally {
      await admin.query(`ALTER DATABASE aibos RESET app.${run}`);
    }
  });

  it('even when search_path puts planted functions and operators first', async () => {
    const role = await temporaryRole('shadowed');
    const table = `app.${run}_shadowed`;
    const schema = `${run}_evil`;
    cleanups.push(`DROP TABLE IF EXISTS ${table}`, `DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(protectedTable(table, 'id int'));
    await admin.query(`GRANT TRUNCATE ON ${table} TO ${role}`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await admin.query(
      `CREATE FUNCTION ${schema}.has_table_privilege(oid, oid, text) RETURNS boolean
       LANGUAGE sql RETURN false`,
    );
    for (const type of ['name', 'oid']) {
      await admin.query(
        `CREATE FUNCTION ${schema}.never(${type}, ${type}) RETURNS boolean LANGUAGE sql RETURN false`,
      );
      await admin.query(
        `CREATE OPERATOR ${schema}.= (LEFTARG = ${type}, RIGHTARG = ${type}, FUNCTION = ${schema}.never)`,
      );
    }
    const client = await connectAs({ user: role, password: secret });
    try {
      await client.query(`SET search_path = ${schema}, pg_catalog`);
      const planted = [
        'has_table_privilege(oid, oid, text)',
        'never(name, name)',
        'never(oid, oid)',
      ];
      expect(await violationsOf(client)).toEqual([
        ...planted.map((name) => ({
          property: 'application-function',
          role,
          detail: `${schema}.${name}`,
        })),
        { property: 'truncate-privilege', role },
      ]);
    } finally {
      await client.end();
      // PUBLIC may execute them, app_runtime included.
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  });

  it('for a superuser hiding behind SET SESSION AUTHORIZATION', async () => {
    const client = await connectAdmin();
    try {
      await client.query('SET SESSION AUTHORIZATION app_runtime');
      expect(await violationsOf(client)).toEqual([{ property: 'assumed-role', role: 'postgres' }]);
    } finally {
      await client.end();
    }
  });

  it('for a member of a predefined role', async () => {
    const role = await temporaryRole('predefined');
    await admin.query(`GRANT pg_execute_server_program TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([
      { property: 'predefined-role', role: 'pg_execute_server_program' },
    ]);
  });

  it('in a database without the application schema, instead of passing on nothing', async () => {
    const database = await temporaryDatabase('no_schema');
    const client = await connectAs({
      user: 'app_runtime',
      password: password('app_runtime'),
      database,
    });
    try {
      const role = 'app_runtime';
      expect(await violationsOf(client)).toEqual([
        { property: 'missing-function', role, detail: TENANT_OPENER },
        ...[...RESTRICTED_BUILTINS]
          .sort()
          .map((detail) => ({ property: 'restricted-function', role, detail })),
        { property: 'schema-missing', role },
        { property: 'set-config-function', role },
        { property: 'settings-update', role },
        { property: 'shared-set-config', role, detail: SET_CONFIG_PUBLIC },
        ...[...SQL_TEXT_FUNCTIONS]
          .sort()
          .map((detail) => ({ property: 'sql-text-function', role, detail })),
        // PostgreSQL's own default for a new database.
        { property: 'temporary-in-database', role },
      ]);
    } finally {
      await client.end();
    }
  });

  it('for a stronger login that only switched to app_runtime', async () => {
    const client = await connect('postgres');
    try {
      await client.query('SET ROLE app_runtime');
      expect(await violationsOf(client)).toEqual([{ property: 'assumed-role', role: 'postgres' }]);
    } finally {
      await client.end();
    }
  });
});
