import { createInterimPolicy } from '@aibos/authz';
import type { Sessions } from '@aibos/identity';
import { describe, expect, it } from 'vitest';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from './routes.ts';

const routes = collectRoutes(
  routePackages({ ping: () => Promise.resolve(), sessions: {} as Sessions }),
);

describe('the routes of the server', () => {
  it('are public only where nobody can have a session yet', () => {
    expect(routes.map(({ id, access }) => [id, access.kind])).toEqual([
      ['health.live', 'public'],
      ['health.ready', 'public'],
      ['session.create', 'public'],
      ['session.delete', 'session'],
      ['session.read', 'session'],
      ['session.tenant.select', 'session'],
      ['tenant.read', 'tenant'],
    ]);
  });

  it('give members read permissions only', () => {
    for (const permission of INTERIM_MEMBER_PERMISSIONS) expect(permission).toMatch(/\.read$/);
    expect(() =>
      createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS }),
    ).not.toThrow();
  });
});
