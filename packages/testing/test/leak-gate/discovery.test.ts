/** `pnpm db:migrate` runs the discovered roots: the sample tables must not be among them. */
import { discoverMigrations, findMigrationRoots } from '@aibos/db/migrate';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repository = resolve(import.meta.dirname, '../../../..');
const sampleRoot = resolve(import.meta.dirname, '../../fixtures/migrations');

describe('sample migrations', () => {
  it('exist, so that the check below means something', async () => {
    expect((await discoverMigrations([sampleRoot])).map((file) => file.name)).toEqual([
      '20260101000000_leak_sample.sql',
    ]);
  });

  it('are not a discovered migration root', async () => {
    const roots = await findMigrationRoots(repository);
    expect(roots.filter((root) => root.includes('fixtures'))).toEqual([]);
    const applied = await discoverMigrations(roots);
    expect(applied.filter((file) => file.sql.includes('leak_sample'))).toEqual([]);
  });
});
