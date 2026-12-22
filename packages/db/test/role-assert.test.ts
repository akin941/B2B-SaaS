/** Database-free: what `assertRuntimeRole` does with answers no real server gives. */
import { describe, expect, it } from 'vitest';
import { assertRuntimeRole, type RoleCheckClient } from '../src/index.ts';

const answering = (rows: unknown[]): RoleCheckClient => ({
  query: () => Promise.resolve({ rows }),
});

describe('assertRuntimeRole', () => {
  it('fails closed when the catalog query returns nothing', async () => {
    await expect(assertRuntimeRole(answering([]))).rejects.toThrow('returned no result');
  });

  it('passes on a single row without a violation', async () => {
    const row = { current_role: 'app_runtime', property: null, role: null, detail: null };
    await expect(assertRuntimeRole(answering([row]))).resolves.toBeUndefined();
  });
});
