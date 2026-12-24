/** Route leak fixtures of signing in, the active tenant and the tenant itself. */
import type { RouteFixture, Unfixtured } from '@aibos/testing';
import type { RouteWorld } from './support/route-world.ts';

export const sessionFixtures: readonly RouteFixture<RouteWorld>[] = [
  { routeId: 'tenant.read', validRequest: () => ({}), ownStatus: 200, writes: [] },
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
  { routeId: 'session.read', reason: 'own session only; no record id; 401 without one' },
  { routeId: 'session.delete', reason: 'ends the own session only; no record id' },
];
