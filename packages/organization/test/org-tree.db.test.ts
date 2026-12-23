/** `getOrgTree` against the seeded fixture, and the Turkish order of names. */
import { newId, TenantId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { withSeededDatabase, type SeededDatabase } from '@aibos/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOrgTree } from '../src/index.ts';

let seeded: SeededDatabase;
beforeAll(async () => {
  const started = performance.now();
  seeded = await withSeededDatabase();
  console.log(`withSeededDatabase: ${String(Math.round(performance.now() - started))} ms`);
});
afterAll(async () => {
  await seeded.close();
});

const inTenant = <T>(tenantId: string, work: (tx: TenantTx) => Promise<T>): Promise<T> =>
  seeded.db.withTenantTx(
    issueTenantContext(seeded.db, {
      tenantId: TenantId.parse(tenantId),
      actor: { type: 'system', name: 'test' },
      requestId: newId(),
    }),
    work,
  );

const RANK = ['legal_entity', 'branch', 'department', 'team'];

describe('getOrgTree', () => {
  it.each(['acme_demo', 'borea_demo'])('is the fixture tree of %s and no other', async (key) => {
    const { fixture } = seeded;
    const tenant = fixture.tenants.find((t) => t.key === key);
    if (!tenant) throw new Error('no such tenant');
    const turkish = new Intl.Collator('tr');
    const expected = fixture.orgNodes
      .filter((node) => node.tenantId === tenant.id)
      .toSorted(
        (x, y) => RANK.indexOf(x.type) - RANK.indexOf(y.type) || turkish.compare(x.name, y.name),
      )
      .map(({ id, type, name, parentId, taxNumber }) => ({
        ...{ id, type, name, parentId, taxNumber },
        ...{ status: 'active', country: null, version: 1 },
      }));
    const tree = await inTenant(tenant.id, getOrgTree);
    expect(tree).toEqual(expected);
    expect(tree.map(({ name }) => name)).toEqual([
      'Demo Tüzel Kişiliği',
      ...['Güney Şube', 'Kuzey Şube'],
      ...['Delivery', 'Destek', 'Saha'],
      ...['Atlas Ekibi', 'Boreal Ekibi', 'Cedar Ekibi', 'Delta Ekibi'],
    ]);
    // Both tenants use the same names, so the ids and the tax number are what tells them apart.
    expect(tree[0]?.taxNumber).toBe(`INVALID-TAX-${tenant.slug}-LE`);
    const foreign = new Set(
      fixture.orgNodes.filter((node) => node.tenantId !== tenant.id).map(({ id }) => id),
    );
    expect(foreign.size).toBe(10);
    expect(tree.filter(({ id }) => foreign.has(id))).toEqual([]);
  });

  // Byte order would give I, i, s, İ, ı, ş.
  it('orders names as Turkish does', async () => {
    const [tenant] = seeded.fixture.tenants;
    if (!tenant) throw new Error('no tenant');
    const root = seeded.fixture.orgNodes.find(
      (node) => node.tenantId === tenant.id && node.type === 'legal_entity',
    );
    await inTenant(tenant.id, async (tx) => {
      for (const name of ['ş', 'i', 'I', 's', 'ı', 'İ']) {
        await sql`INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
                  VALUES (${tenant.id}, ${newId()}, 'department', ${name}, ${root?.id},
                          'legal_entity')`.execute(tx);
      }
    });
    const names = (await inTenant(tenant.id, getOrgTree)).map(({ name }) => name);
    expect(names.filter((name) => name.length === 1)).toEqual(['ı', 'I', 'i', 'İ', 's', 'ş']);
  });
});
