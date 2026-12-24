/** Route leak fixtures of signing in, the active tenant and the tenant itself. */
import type { RouteFixture, Unfixtured } from '@aibos/testing';
import type { RouteWorld } from './support/route-world.ts';

export const sessionFixtures: readonly RouteFixture<RouteWorld>[] = [
  {
    routeId: 'tenant.read',
    validRequest: () => ({}),
    ownStatus: 200,
    writes: [],
    unaffectedByGrowth:
      'the name, address and language of the tenant: no row is ever added to them',
  },
  {
    routeId: 'session.read',
    validRequest: () => ({}),
    ownStatus: 200,
    writes: [],
    unaffectedByGrowth:
      'the person and their memberships: another person of the tenant is not shown',
  },
  {
    routeId: 'session.tenant.select',
    // It writes the person's choice of tenant, which belongs to no tenant.
    validRequest: (world, key) => ({ body: { membershipId: world.membershipOf(key) } }),
    ownStatus: 200,
    writes: [],
  },
];

export const sessionUnfixtured: readonly Unfixtured[] = [
  { routeId: 'health.live', reason: 'public, answers a constant' },
  { routeId: 'health.ready', reason: 'public, says whether the database answers' },
  { routeId: 'session.create', reason: 'public: signing in; no record id' },
  {
    routeId: 'session.delete',
    reason: 'a fixture would end the session that the suite works with; no record id',
    coveredBy: 'apps/server/test/session.db.test.ts',
  },
];
