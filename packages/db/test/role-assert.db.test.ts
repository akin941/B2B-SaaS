import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertRuntimeRole, RuntimeRoleError, type RoleViolation } from '../src/index.ts';
import { connect, connectAs, password, prefix } from './database.ts';

const run = prefix();
const secret = randomBytes(24).toString('hex');
const temporaryRoles: string[] = [];
let admin: pg.Client;

beforeAll(async () => {
  admin = await connect('postgres');
});

afterAll(async () => {
  for (const role of temporaryRoles.reverse()) {
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
  }
  await admin.end();
});

async function temporaryRole(suffix: string, options = ''): Promise<string> {
  const role = `${run}_${suffix}`;
  await admin.query(`CREATE ROLE ${role} LOGIN ${options} PASSWORD '${secret}'`);
  temporaryRoles.push(role);
  return role;
}

async function violationsOf(client: pg.Client): Promise<readonly RoleViolation[]> {
  try {
    await assertRuntimeRole(client);
    return [];
  } catch (error) {
    if (error instanceof RuntimeRoleError) return error.violations;
    throw error;
  }
}

async function violationsOfLogin(user: string): Promise<readonly RoleViolation[]> {
  const client = await connectAs({ user, password: secret });
  try {
    return await violationsOf(client);
  } finally {
    await client.end();
  }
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
      await expect(assertRuntimeRole(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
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

  it.each([
    ['SUPERUSER', 'superuser'],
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
    await admin.query(`CREATE ${kind} ${object}${definition}`);
    await admin.query(`ALTER ${kind} ${object} OWNER TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([{ property, role }]);
  });

  it('for a member of a predefined role', async () => {
    const role = await temporaryRole('predefined');
    await admin.query(`GRANT pg_execute_server_program TO ${role}`);
    expect(await violationsOfLogin(role)).toEqual([
      { property: 'predefined-role', role: 'pg_execute_server_program' },
    ]);
  });

  it('in a database without the application schema, instead of passing on nothing', async () => {
    const client = await connectAs({
      user: 'app_runtime',
      password: password('app_runtime'),
      database: 'postgres',
    });
    try {
      expect(await violationsOf(client)).toEqual([
        { property: 'schema-missing', role: 'app_runtime' },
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
