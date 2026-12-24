/**
 * The route leak gate over every route of the server (security T3, T6): signed in as a person of
 * one tenant, with the ids of the other, and again with the two exchanged.
 *
 * Which line of defence this proves: M1 has no tenant filter of the application beside row-level
 * security until `scopeFilter` (A2-03), so what stays green here is row-level security with the
 * context that the guard sets. The other half of security architecture §5, "row-level security
 * off, application filter on", becomes testable with A2-04.
 *
 * route-mutation.db.test.ts proves that each rule can fail.
 */
import { newId } from '@aibos/contracts';
import { renameNode } from '@aibos/organization';
import { differences, runRouteLeakSuite, type RouteLeakResult } from '@aibos/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectRoutes, routePackages } from '../src/routes.ts';
import { organizationFixtures } from './organization-routes.fixtures.ts';
import { sessionFixtures, sessionUnfixtured } from './session-routes.fixtures.ts';
import { createRouteWorld, type RouteWorld, type ServedApi } from './support/route-world.ts';

const fixtures = [...organizationFixtures, ...sessionFixtures];
/** The manifest as the composition root makes it; nothing of it is called here. */
const routes = collectRoutes(
  routePackages({ ping: () => Promise.resolve(), sessions: {} as never }),
);
const declared = routes.filter(({ access }) => access.kind === 'tenant');

let world: RouteWorld;
let api: ServedApi;
beforeAll(async () => {
  world = await createRouteWorld();
  api = await world.serve();
});
afterAll(async () => {
  await world.close();
});

describe('every route of the server', () => {
  let result: RouteLeakResult;

  it('keeps the tenants apart', async () => {
    result = await runRouteLeakSuite({
      ...{ inject: api.inject, routes, fixtures, unfixtured: sessionUnfixtured },
      ...{ world, probe: world.probe },
    });
    process.stdout.write(
      `route leak suite: ${String(result.checked)} of ${String(declared.length)} tenant routes ` +
        `checked, ${String(result.checkedOther)} other with record ids, ` +
        `${String(result.requests)} requests, ${String(result.findings.length)} findings\n` +
        `checked: ${declared.map(({ id }) => id).join(', ')}\n`,
    );
    expect(result.findings).toEqual([]);
    expect(declared.length).toBeGreaterThan(0);
    expect(result.checked).toBeGreaterThanOrEqual(declared.length);
    expect(result.checkedOther).toBe(1);
  }, 120_000);

  // Proof that the canary check would see something: the own tenant's is where the other's is not.
  it('shows each tenant its own canary, so that the other one would be seen', async () => {
    for (const tenant of world.tenants) {
      for (const url of ['/api/v1/tenant', '/api/v1/organization/tree', '/api/v1/session']) {
        const answer = await api.inject({ method: 'GET', url, headers: tenant.headers });
        const acme = tenant.key === 'acme_demo';
        expect(answer.body).toContain(acme ? 'canary/acme demo' : 'canary/borea demo');
      }
    }
  });

  it('answers for the membership of another person as for none', async () => {
    const [own, other] = world.tenants;
    const select = (membershipId: string) =>
      api.inject({
        method: 'PUT',
        url: '/api/v1/session/active-tenant',
        headers: { ...own.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ membershipId }),
      });
    const unknown = await select(newId());
    expect([403, 404]).toContain(unknown.status);
    // A colleague of the same tenant, and a person of the other.
    for (const theirs of [world.colleagueOf(own.key), world.colleagueOf(other.key)]) {
      expect(differences(await select(theirs), unknown)).toEqual([]);
    }
    const view = await api.inject({ method: 'GET', url: '/api/v1/session', headers: own.headers });
    expect(JSON.parse(view.body)).toMatchObject({
      activeMembershipId: world.membershipOf(own.key),
    });
  });
});

describe('the probe', () => {
  it('differs when one row of the tenant changes, and only then', async () => {
    const [a, b] = world.tenants;
    const before = await Promise.all([world.probe(a.tenantId), world.probe(b.tenantId)]);
    expect(Object.keys(before[1].tables)).toEqual(
      expect.arrayContaining(['app.tenant', 'app.org_node', 'app.membership', 'app.audit_event']),
    );
    expect((await world.probe(b.tenantId)).tables).toEqual(before[1].tables);
    await world.inTenant(b.key, (tx, ctx) =>
      renameNode.execute(tx, ctx, {
        ...{ id: world.nodeOf(b.key, 'Saha'), expectedVersion: 2, name: 'Renamed' },
      }),
    );
    const after = await world.probe(b.tenantId);
    expect(after.tables['app.org_node']).not.toBe(before[1].tables['app.org_node']);
    expect(after.tables['app.membership']).toBe(before[1].tables['app.membership']);
    expect((await world.probe(a.tenantId)).tables).toEqual(before[0].tables);
  });
});
