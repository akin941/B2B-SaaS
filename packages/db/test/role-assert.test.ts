/** Database-free: what `assertRuntimeRole` does with answers no real server gives. */
import { describe, expect, it } from 'vitest';
import {
  AllowedRoleSettingsError,
  assertRuntimeRole,
  type RoleCheckClient,
} from '../src/bootstrap/index.ts';

const answering = (rows: unknown[]): RoleCheckClient => ({
  query: () => Promise.resolve({ rows }),
});

describe('assertRuntimeRole', () => {
  it('fails closed when the catalog query returns nothing', async () => {
    await expect(assertRuntimeRole(answering([]))).rejects.toThrow('returned no result');
  });

  const clean = { current_role: 'app_runtime', property: null, role: null, detail: null };

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'lock_timeout=1'],
    ['[null]', [null]],
    ['[undefined]', [undefined]],
    ["['x=1', undefined]", ['x=1', undefined]],
    ['a hole', new Array<string>(1)],
    ['an empty entry', ['']],
    ['no value', ['lock_timeout']],
    ['no name', ['=1']],
    ['a padded name', [' lock_timeout=1']],
    ['app.*', ['app.tenant_id=B']],
    ['APP.*', ['App.tenant_id=B']],
    ['row_security', ['row_security=off']],
    ['role', ['role=app_owner']],
    ['session_authorization', ['session_authorization=postgres']],
    ['search_path', ['Search_Path=public']],
    ['session_preload_libraries', ['session_preload_libraries=auto_explain']],
    ['local_preload_libraries', ['Local_Preload_Libraries=auto_explain']],
  ])('refuses %s as allowedRoleSettings, before querying', async (_name, allowed) => {
    let queried = false;
    const client: RoleCheckClient = {
      query: () => {
        queried = true;
        return Promise.resolve({ rows: [clean] });
      },
    };
    await expect(assertRuntimeRole(client, allowed as string[])).rejects.toThrow(
      AllowedRoleSettingsError,
    );
    expect(queried).toBe(false);
  });

  it('accepts exact name=value entries', async () => {
    await expect(
      assertRuntimeRole(answering([clean]), ['lock_timeout=5000', 'pg_stat_statements.track=all']),
    ).resolves.toBeUndefined();
  });

  it('passes on a single row without a violation', async () => {
    await expect(assertRuntimeRole(answering([clean]))).resolves.toBeUndefined();
  });
});
