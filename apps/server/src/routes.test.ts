import { createInterimPolicy } from '@aibos/authz';
import { describe, expect, it } from 'vitest';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from './routes.ts';

const routes = collectRoutes(routePackages({ ping: () => Promise.resolve() }));

describe('the routes of the server', () => {
  it('are the two health routes, both public', () => {
    expect(routes.map(({ id, access }) => [id, access.kind])).toEqual([
      ['health.live', 'public'],
      ['health.ready', 'public'],
    ]);
  });

  it('give members read permissions only', () => {
    for (const permission of INTERIM_MEMBER_PERMISSIONS) expect(permission).toMatch(/\.read$/);
    expect(() =>
      createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS }),
    ).not.toThrow();
  });
});
