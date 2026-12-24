/** `app.try_lock_tenant_topic`, the one advisory lock app_runtime can take. */
import { newId } from '@aibos/contracts';
import { createScratchDatabase, type ScratchDb } from '@aibos/db/test-support';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const LOCK = `SELECT app.try_lock_tenant_topic('organization.tree') AS locked`;
const [a, b] = [newId(), newId()];
let scratch: ScratchDb;
type Client = Awaited<ReturnType<ScratchDb['connect']>>;
let superuser: Client;
let one: Client;
let two: Client;

beforeAll(async () => {
  const template = process.env['AIBOS_SEEDED_TEMPLATE'];
  if (template === undefined) throw new Error('No seeded template: run with the global setup');
  scratch = await createScratchDatabase({ template: { name: template } });
  superuser = await scratch.connect('superuser');
  one = await scratch.connect('app_runtime');
  two = await scratch.connect('app_runtime');
});
afterAll(async () => {
  await Promise.all([one.end(), two.end(), superuser.end()]);
  await scratch.drop();
});

/** A transaction of this tenant; the lock needs the setting alone, not a row of the tenant. */
async function open(client: Client, tenantId: string): Promise<void> {
  await client.query('BEGIN');
  await client.query(`SELECT app.open_tenant_transaction($1, 'system:lock-test')`, [tenantId]);
}
const locked = async (client: Client) =>
  (await client.query<{ locked: boolean }>(LOCK)).rows[0]?.locked;

describe('app.try_lock_tenant_topic', () => {
  beforeEach(async () => {
    await open(one, a);
  });
  afterEach(async () => {
    await Promise.all([one.query('ROLLBACK'), two.query('ROLLBACK')]);
  });

  it('keeps a second transaction of the tenant out until the first one ends', async () => {
    await open(two, a);
    expect(await locked(one)).toBe(true);
    expect(await locked(two)).toBe(false);
    await one.query('COMMIT');
    expect(await locked(two)).toBe(true);
  });

  it('is another lock for another tenant', async () => {
    await open(two, b);
    expect(await locked(one)).toBe(true);
    expect(await locked(two)).toBe(true);
  });

  it('takes the key from the tenant of the transaction and the topic', async () => {
    await superuser.query('BEGIN');
    try {
      await superuser.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `organization.tree:${a}`,
      ]);
      expect(await locked(one)).toBe(false);
    } finally {
      await superuser.query('ROLLBACK');
    }
    expect(await locked(one)).toBe(true);
  });

  it.each([
    ['another topic', `'organization.other'`],
    ['a topic that spells a tenant', `'organization.tree:${b}'`],
    ['no topic', 'NULL'],
  ])('refuses %s', async (_, topic) => {
    await expect(one.query(`SELECT app.try_lock_tenant_topic(${topic})`)).rejects.toMatchObject({
      code: '22023',
    });
  });

  it('refuses without a tenant', async () => {
    await two.query('BEGIN');
    await expect(two.query(LOCK)).rejects.toMatchObject({ code: '55000' });
  });
});

describe('who may call it', () => {
  it.each(['app_auth', 'app_queue'] as const)('not %s', async (role) => {
    const client = await scratch.connect(role);
    try {
      await expect(client.query(LOCK)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.end();
    }
  });
});

/**
 * Names of types are looked for in `pg_temp` first, whatever `search_path` says, and PL/pgSQL looks
 * them up when the function runs. A role that could make temporary objects would plant a domain
 * with the name of a type the function writes without its schema, and its check would run as the
 * owner. The bootstrap takes TEMPORARY away; the function must not depend on that.
 */
describe('with TEMPORARY on the database', () => {
  const database = async (statement: 'GRANT' | 'REVOKE') =>
    superuser.query(
      `${statement} TEMPORARY ON DATABASE ${scratch.name} ${statement === 'GRANT' ? 'TO' : 'FROM'} app_runtime`,
    );

  it.each(['text', 'bool', 'uuid'])(
    'a temporary domain %s runs nothing as the owner of the function',
    async (type) => {
      await database('GRANT');
      const client = await scratch.connect('app_runtime');
      try {
        // Raises for everybody but the session's own role, so that a call as the owner is seen.
        await client.query(`CREATE FUNCTION pg_temp.mine(value pg_catalog.text) RETURNS boolean
          LANGUAGE plpgsql AS $$ BEGIN
            IF current_user <> 'app_runtime' THEN RAISE EXCEPTION 'ran as %', current_user; END IF;
            RETURN true;
          END $$`);
        await client.query('GRANT EXECUTE ON FUNCTION pg_temp.mine(pg_catalog.text) TO PUBLIC');
        const base = type === 'text' ? 'text' : type;
        await client.query(
          `CREATE DOMAIN pg_temp.${type} AS pg_catalog.${base} CHECK (pg_temp.mine(VALUE::pg_catalog.text))`,
        );
        await client.query(`GRANT USAGE ON TYPE pg_temp.${type} TO PUBLIC`);
        await open(client, a);
        expect(await locked(client)).toBe(true);
      } finally {
        await client.end();
        await database('REVOKE');
      }
    },
  );
});
