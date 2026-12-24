/**
 * The route leak gate over every route of the server (security T3, T6): signed in as a person of
 * one tenant, with the ids of the other, and again with the two exchanged.
 *
 * Which line of defence this proves: there is no tenant filter of the application beside row-level
 * security until `scopeFilter` exists, so what stays green here is row-level security with the
 * context that the guard sets. The other half of security architecture §5, "row-level security
 * off, application filter on", becomes testable once scopes are enforced.
 *
 * route-mutation.db.test.ts proves that each rule can fail.
 */
import { newId } from '@aibos/contracts';
import { renameNode } from '@aibos/organization';
import { repositoryRoot } from '@aibos/db/test-support';
import { differences, LEAK_RULES, runRouteLeakSuite } from '@aibos/testing';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { organizationFixtures } from './organization-routes.fixtures.ts';
import { sessionFixtures, sessionUnfixtured } from './session-routes.fixtures.ts';
import { createRouteWorld, type RouteWorld, type ServedApi } from './support/route-world.ts';

const fixtures = [...organizationFixtures, ...sessionFixtures];

/** What a developer who meets a finding needs to know; printed with the findings. */
const HELP = `
A new route needs a fixture: a request that succeeds for a tenant with records of its own.
  write it in apps/server/test/<package>-routes.fixtures.ts, shaped as RouteFixture
  ({ routeId, validRequest(world, tenantKey), ownStatus, writes }), and add the list to
  \`fixtures\` in apps/server/test/route-leaks.db.test.ts: a file is not found by itself.
"grow() changes nothing in <table>": a new tenant table needs a row in grow()
  (apps/server/test/support/route-world.ts, packages/testing/src/database/tenant-rows.ts).
What each rule means: packages/testing/src/leak-gate/README.md, "Route kapısı".
`;

let world: RouteWorld;
let api: ServedApi;
beforeAll(async () => {
  world = await createRouteWorld();
  api = await world.serve();
});
afterAll(async () => {
  await world.close();
});

/** Rejects after `ms`: the suite's time grows with the number of routes, and so does its limit. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the route leak suite took over ${String(ms)} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

describe('every route of the server', () => {
  // No limit of Vitest: the one inside is derived from the routes that the server mounts.
  it('keeps the tenants apart', { timeout: 0 }, async () => {
    // The list is what this server mounts: a second one could differ from it.
    const { routes } = api;
    const declared = routes.filter(({ access }) => access.kind === 'tenant');
    const others = routes.filter(
      ({ id, access }) => access.kind !== 'tenant' && fixtures.some((f) => f.routeId === id),
    );
    const result = await within(
      60_000 + 20_000 * routes.length,
      runRouteLeakSuite({
        ...{ inject: api.inject, routes, fixtures, unfixtured: sessionUnfixtured },
        ...{ world, probe: world.probe },
      }),
    );
    process.stdout.write(
      `route leak suite: ${String(result.checked)} of ${String(declared.length)} tenant routes ` +
        `checked, ${String(result.checkedOther)} session routes, ` +
        `${String(result.requests)} requests, ${String(result.findings.length)} findings\n` +
        `checked: ${[...declared, ...others].map(({ id }) => id).join(', ')}\n` +
        `rules: ${LEAK_RULES.join(', ')}\n`,
    );
    expect(result.findings, HELP).toEqual([]);
    expect(declared.length).toBeGreaterThan(0);
    expect(result.checked).toBe(declared.length);
    expect(result.checkedOther, HELP).toBe(others.length);
    for (const { coveredBy } of sessionUnfixtured) {
      if (coveredBy) expect(existsSync(resolve(repositoryRoot, coveredBy)), coveredBy).toBe(true);
    }
  });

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
