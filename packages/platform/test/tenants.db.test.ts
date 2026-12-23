/** Creating and reading a tenant, against the real tables. */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getCurrentTenant, provisionTenant, type NewTenant } from '../src/index.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: [resolve(repositoryRoot, 'packages/platform/migrations')],
  });
  superuser = await scratch.connect('superuser');
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  db = await createDb({ host, port, user, database: scratch.name, password: secret, poolSize: 2 });
});

afterAll(async () => {
  await Promise.all([db.close(), superuser.end()]);
  await scratch.drop();
});

const input = (change: Partial<NewTenant> = {}): NewTenant => ({
  slug: `t-${newId()}`,
  name: 'Örnek Işık A.Ş.',
  locale: 'tr',
  baseCurrency: 'TRY',
  ...change,
});
const contextOf = (tenantId: string) =>
  issueTenantContext(db, {
    tenantId,
    actor: { type: 'system', name: 'test' },
    requestId: newId(),
  });
const all = async () =>
  (await superuser.query<Record<string, unknown>>('SELECT * FROM app.tenant ORDER BY id')).rows;

describe('provisionTenant', () => {
  it('creates an active tenant that its own transactions see, and no other', async () => {
    const values = input();
    const tenant = await provisionTenant(db, values);
    expect(tenant).toEqual({ ...values, id: tenant.id, status: 'active', version: 1 });
    await provisionTenant(db, input());
    expect(await db.withTenantTx(contextOf(tenant.id), getCurrentTenant)).toEqual(tenant);
  });

  it('is a CONFLICT for a slug that is taken, and leaves nothing half-written', async () => {
    const values = input();
    await provisionTenant(db, values);
    const before = await all();
    const second = provisionTenant(db, { ...values, name: 'Other' });
    await expect(second).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'slug' } });
    expect(await all()).toEqual(before);
    // At the same moment too: exactly one.
    const { slug } = input();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => provisionTenant(db, input({ slug }))),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(await all()).toHaveLength(before.length + 1);
  });

  it.each<[string, Partial<Record<keyof NewTenant, unknown>>]>([
    ['slug', { slug: 'Büyük' }],
    ['slug', { slug: '-a' }],
    ['slug', { slug: 'a--b' }],
    ['slug', { slug: 'a\n' }],
    ['slug', { slug: 'a'.repeat(64) }],
    ['name', { name: '  ' }],
    ['locale', { locale: 'de' }],
    ['baseCurrency', { baseCurrency: 'try' }],
  ])('refuses a wrong %s: %j', async (field, change) => {
    const before = await all();
    const call = provisionTenant(db, { ...input(), ...change } as NewTenant);
    await expect(call).rejects.toMatchObject({ code: 'VALIDATION_FAILED', params: { field } });
    expect(await all()).toEqual(before);
  });
});

describe('getCurrentTenant', () => {
  it('is NOT_FOUND in the context of a tenant that does not exist', async () => {
    const call = db.withTenantTx(contextOf(newId()), getCurrentTenant);
    await expect(call).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the table', () => {
  // The application checks the same; the database does not rely on it.
  it.each([
    ['slug', "'Upper'"],
    ['slug', "'a_b'"],
    ['slug', "E'a\\n'"],
    ['name', "''"],
    ['locale', "'de'"],
    ['base_currency', "'EURO'"],
    ['base_currency', "'try'"],
    ['status', "'gone'"],
    ['version', '0'],
  ])('refuses %s = %s', async (column, value) => {
    const { id } = await provisionTenant(db, input());
    const text = `UPDATE app.tenant SET ${column} = ${value} WHERE id = $1`;
    await expect(superuser.query(text, [id])).rejects.toMatchObject({
      code: '23514',
      constraint: `tenant_${column}_check`,
    });
  });
});
