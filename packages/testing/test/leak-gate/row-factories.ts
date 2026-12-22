/**
 * The row factory of every tenant table. A task that adds a tenant table adds its factory here in
 * the same change as the migration (src/leak-gate/README.md, "Satır fabrikaları").
 */
import { randomUUID } from 'node:crypto';
import { registerRowFactory, type Tx } from '../../src/leak-gate/rows.ts';

registerRowFactory('app.leak_sample', {
  row: () =>
    Promise.resolve({
      values: { id: randomUUID(), code: `code-${randomUUID()}`, note: 'before' },
      change: { column: 'note', value: 'after' },
    }),
});

async function parent(tx: Tx, tenantId: string): Promise<string> {
  const id = randomUUID();
  await tx.query('INSERT INTO app.leak_sample (tenant_id, id, code) VALUES ($1, $2, $3)', [
    tenantId,
    id,
    `code-${id}`,
  ]);
  return id;
}

registerRowFactory('app.leak_sample_child', {
  row: async (tx, tenantId) => ({
    values: { id: randomUUID(), parent_id: await parent(tx, tenantId) },
    change: { column: 'parent_id', value: await parent(tx, tenantId) },
  }),
});
