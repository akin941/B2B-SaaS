/**
 * The routes of the organization tree as they are mounted, against the seeded fixture: with the
 * session and tenant ports in the test's hands, and once as `api` mode puts the server together.
 */
import { createInterimPolicy, type PolicyPort } from '@aibos/authz';
import { Secret } from '@aibos/config';
import { newId, TenantId, UserId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import {
  createMembership,
  createUser,
  finishUser,
  setMembershipStatus,
  type AuthSettings,
  type Sessions,
} from '@aibos/identity';
import { createBetterAuthPort } from '@aibos/identity/better-auth';
import {
  canaryOf,
  findForeignCanaries,
  withSeededDatabase,
  type SeededDatabase,
  type TenantKey,
} from '@aibos/testing';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionParts } from '../src/api.ts';
import { buildServer, type HttpConfig } from '../src/http/server.ts';
import { collectRoutes, INTERIM_MEMBER_PERMISSIONS, routePackages } from '../src/routes.ts';

let seeded: SeededDatabase;
beforeAll(async () => {
  seeded = await withSeededDatabase();
});
afterAll(async () => {
  await seeded.close();
});

const tenantOf = (key: TenantKey) => {
  const found = seeded.fixture.tenants.find((tenant) => tenant.key === key);
  if (!found) throw new Error('no such tenant');
  return found;
};
const nodeOf = (key: TenantKey, name: string): string => {
  const { id } = tenantOf(key);
  const found = seeded.fixture.orgNodes.find((n) => n.tenantId === id && n.name === name);
  if (!found) throw new Error(`no node ${name}`);
  return found.id;
};
const memberOf = (key: TenantKey) => {
  const { id } = tenantOf(key);
  const found = seeded.fixture.memberships.find((m) => m.tenantId === id && m.status === 'active');
  if (!found) throw new Error('no member');
  return found;
};

const allowAll: PolicyPort = {
  assertServes: () => undefined,
  authorize: () => Promise.resolve({ allowed: true, reason: 'test' }),
};
const interim = () => createInterimPolicy({ memberPermissions: INTERIM_MEMBER_PERMISSIONS });

const ORIGIN = 'https://app.example.test';
const CONFIG: HttpConfig = {
  ...{ bodyLimitBytes: 4_000, maxJsonDepth: 4, headersTimeoutMs: 5_000 },
  ...{ requestTimeoutMs: 5_000, portTimeoutMs: 5_000, trustedProxies: [] },
  ...{ transactionTimeoutMs: 60_000, handlerMarginMs: 15_000 },
  ...{ allowedOrigins: [ORIGIN], requestsPerMinute: 600, denialsPerMinute: 100 },
};

/** The server with the routes of the composition root, and a signed-in member of one tenant. */
function serving(key: TenantKey, policy: PolicyPort) {
  const { userId, id: membershipId, tenantId } = memberOf(key);
  const app = buildServer({
    // The session routes are mounted with the rest; no test here calls them.
    routes: collectRoutes(
      routePackages({ ping: () => seeded.db.ping(), sessions: {} as Sessions }),
    ),
    ports: {
      sessions: {
        resolve: () =>
          Promise.resolve({
            ...{ userId: UserId.parse(userId), sessionId: 's' },
            expiresAt: new Date(Date.now() + 60_000),
          }),
      },
      tenants: {
        resolve: ({ requestId }) =>
          Promise.resolve(
            issueTenantContext(seeded.db, {
              tenantId: TenantId.parse(tenantId),
              actor: { type: 'human', userId, membershipId },
              requestId,
            }),
          ),
      },
      policy,
      limited: () => Promise.resolve(),
      db: seeded.db,
      log: () => undefined,
    },
    config: CONFIG,
  });
  const call = async (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object) => {
    const reply = await app.inject({
      method,
      url: `/api/v1/organization${path}`,
      headers: { origin: ORIGIN },
      ...(payload && { payload }),
    });
    const body = reply.json<Record<string, unknown>>();
    const error = body['error'] as { code: string; params?: unknown } | undefined;
    return {
      status: reply.statusCode,
      body,
      text: reply.body,
      // Without the request id, which differs every time.
      error: error && { code: error.code, params: error.params },
    };
  };
  return { call, membershipId, close: () => app.close() };
}

interface Node {
  id: string;
  name: string;
  status: string;
  version: number;
  parentId: string | null;
}

/** Every write route after the creation, on one team of tenant `key`. */
const changes = (key: TenantKey, team: string) =>
  [
    [
      'PATCH',
      `/nodes/${team}`,
      { expectedVersion: 1, name: 'Renamed' },
      'organization.node.rename',
    ],
    [
      'POST',
      `/nodes/${team}/move`,
      { expectedVersion: 2, newParentId: nodeOf(key, 'Saha') },
      'organization.node.move',
    ],
    ['POST', `/nodes/${team}/archive`, { expectedVersion: 3 }, 'organization.node.archive'],
  ] as const;

/** Every write route with an input that is fine for tenant `key`. */
const writes = (key: TenantKey, team: string) =>
  [
    [
      'POST',
      '/nodes',
      { type: 'team', parentId: nodeOf(key, 'Destek'), name: 'By HTTP' },
      'organization.node.create',
    ],
    ...changes(key, team),
  ] as const;

type Tables = {
  'app.org_node': { id: string; name: string; status: string; version: number };
  'app.audit_event': {
    id: string;
    action_key: string;
    outcome: string;
    actor_id: string;
    occurred_at: Date;
  };
};

const stored = (key: TenantKey) =>
  seeded.db.withTenantTx(
    issueTenantContext(seeded.db, {
      tenantId: TenantId.parse(tenantOf(key).id),
      actor: { type: 'system', name: 'test' },
      requestId: newId(),
    }),
    async (tx) => {
      const tables = tx.$extendTables<Tables>();
      return {
        nodes: await tables.selectFrom('app.org_node').selectAll().orderBy('id').execute(),
        events: await tables
          .selectFrom('app.audit_event')
          .select(['action_key', 'outcome', 'actor_id'])
          .orderBy('occurred_at')
          .orderBy('id')
          .execute(),
      };
    },
  );

describe('with the interim policy', () => {
  it('a member reads the tree of the own tenant', async () => {
    const server = serving('acme_demo', interim());
    const { status, body } = await server.call('GET', '/tree');
    expect(status).toBe(200);
    const nodes = body['nodes'] as Node[];
    expect(nodes).toHaveLength(10);
    expect(Object.keys(nodes[0] ?? {}).sort()).toEqual(
      ['id', 'name', 'parentId', 'status', 'type', 'version'].sort(),
    );
    expect(nodes.map(({ id }) => id)).not.toContain(nodeOf('borea_demo', 'Saha'));
    await server.close();
  });

  it('every write route answers the same 403, changes nothing and records the denial', async () => {
    const server = serving('acme_demo', interim());
    const before = await stored('acme_demo');
    const refused = writes('acme_demo', nodeOf('acme_demo', 'Cedar Ekibi'));
    for (const [method, path, payload] of refused) {
      const answer = await server.call(method, path, payload);
      expect([answer.status, answer.error]).toEqual([403, { code: 'FORBIDDEN' }]);
    }
    const after = await stored('acme_demo');
    expect(after.nodes).toEqual(before.nodes);
    expect(after.events.slice(before.events.length)).toEqual(
      refused.map(([, , , action_key]) => ({
        ...{ action_key, outcome: 'denied', actor_id: server.membershipId },
      })),
    );
    await server.close();
  });
});

describe('with a policy that allows everything', () => {
  it('the write routes work, each with one event', async () => {
    const server = serving('acme_demo', allowAll);
    const before = (await stored('acme_demo')).events.length;
    const created = await server.call('POST', '/nodes', {
      ...{ type: 'team', parentId: nodeOf('acme_demo', 'Destek'), name: 'By HTTP' },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: 'By HTTP', status: 'active', version: 1 });
    const answers = [];
    const team = created.body['id'] as string;
    for (const [method, path, payload] of changes('acme_demo', team)) {
      const { status, body } = await server.call(method, path, payload);
      expect(status).toBe(200);
      answers.push(body);
    }
    expect(answers).toMatchObject([
      { name: 'Renamed', version: 2 },
      { parentId: nodeOf('acme_demo', 'Saha'), version: 3 },
      { status: 'archived', version: 4 },
    ]);
    const { events } = await stored('acme_demo');
    expect(events.slice(before)).toEqual(
      writes('acme_demo', team).map(([, , , action_key]) => ({
        ...{ action_key, outcome: 'succeeded', actor_id: server.membershipId },
      })),
    );
    const names = async (query: string) =>
      ((await server.call('GET', `/tree${query}`)).body['nodes'] as Node[]).map(({ name }) => name);
    expect(await names('')).not.toContain('Renamed');
    expect(await names('?includeArchived=false')).not.toContain('Renamed');
    expect(await names('?includeArchived=true')).toContain('Renamed');
    expect((await server.call('GET', '/tree?includeArchived=1')).status).toBe(400);
    await server.close();
  });

  it('says why it refuses, and writes no event for that', async () => {
    const server = serving('acme_demo', allowAll);
    const before = await stored('acme_demo');
    const saha = nodeOf('acme_demo', 'Saha');
    const delivery = nodeOf('acme_demo', 'Delivery');
    const cases = [
      ['POST', '/nodes', { type: 'branch', parentId: saha, name: 'x' }, 400, 'org.parent_rank'],
      ['POST', '/nodes', { type: 'team', parentId: saha, name: ' ' }, 400, 'org.name'],
      // Over the length of a name, under the limit of a body: the same reason as any bad name.
      [
        'POST',
        '/nodes',
        { type: 'team', parentId: saha, name: 'x'.repeat(2_000) },
        400,
        'org.name',
      ],
      ['PATCH', `/nodes/${delivery}`, { expectedVersion: 9, name: 'x' }, 409, undefined],
      [
        'POST',
        `/nodes/${delivery}/archive`,
        { expectedVersion: 1 },
        400,
        'org.has_active_children',
      ],
    ] as const;
    for (const [method, path, payload, status, reason] of cases) {
      const answer = await server.call(method, path, payload);
      expect([answer.status, answer.error?.params]).toEqual([status, reason && { reason }]);
    }
    expect(await stored('acme_demo')).toEqual(before);
    await server.close();
  });

  it('refuses a body that names a tenant or a field of the server', async () => {
    const server = serving('acme_demo', allowAll);
    for (const extra of [
      { tenantId: tenantOf('borea_demo').id },
      { id: newId() },
      { version: 9 },
    ]) {
      const answer = await server.call('POST', '/nodes', {
        ...{ type: 'team', parentId: nodeOf('acme_demo', 'Saha'), name: 'x', ...extra },
      });
      expect(answer.status).toBe(400);
    }
    await server.close();
  });

  it('answers for another tenant as for nothing, and shows nothing of it', async () => {
    const borea = serving('borea_demo', allowAll);
    const acme = serving('acme_demo', allowAll);
    // The marker of the other tenant, where its name is stored.
    const marked = nodeOf('borea_demo', 'Delta Ekibi');
    const canary = canaryOf('borea_demo');
    const planted = await borea.call('PATCH', `/nodes/${marked}`, {
      expectedVersion: 1,
      name: canary,
    });
    // Proof that the search would find it.
    expect(findForeignCanaries(planted.text, 'acme_demo')).toEqual([canary]);
    const before = await stored('borea_demo');

    const own = nodeOf('acme_demo', 'Boreal Ekibi');
    const probes = (foreign: string) =>
      [
        ['POST', '/nodes', { type: 'team', parentId: foreign, name: 'x' }],
        ['PATCH', `/nodes/${foreign}`, { expectedVersion: 1, name: 'x' }],
        ['POST', `/nodes/${foreign}/move`, { expectedVersion: 1, newParentId: own }],
        ['POST', `/nodes/${own}/move`, { expectedVersion: 1, newParentId: foreign }],
        ['POST', `/nodes/${foreign}/archive`, { expectedVersion: 1 }],
      ] as const;
    const answered = async (foreign: string) => {
      const answers = [];
      for (const [method, path, payload] of probes(foreign)) {
        const { status, error, text } = await acme.call(method, path, payload);
        expect(findForeignCanaries(text, 'acme_demo')).toEqual([]);
        answers.push([status, error]);
      }
      return answers;
    };
    const theirs = await answered(marked);
    expect(theirs).toEqual(await answered(newId()));
    expect(theirs).toEqual(probes(marked).map(() => [404, { code: 'NOT_FOUND' }]));

    const tree = await acme.call('GET', '/tree?includeArchived=true');
    expect(findForeignCanaries(tree.text, 'acme_demo')).toEqual([]);
    expect(tree.text).not.toContain(marked);
    expect(await stored('borea_demo')).toEqual(before);
    await Promise.all([acme.close(), borea.close()]);
  });
});

/** As `api` mode puts it together, but for a quick password hashing and the policy of a case. */
describe('over a real session and the active tenant', () => {
  const digest = (password: string) => createHash('sha256').update(password).digest('hex');
  const SETTINGS: AuthSettings = {
    secret: new Secret(randomBytes(32).toString('hex')),
    ...{ origin: ORIGIN, allowInsecureLoopback: false },
    ...{ idleTimeoutMs: 60 * 60_000, absoluteTimeoutMs: 24 * 60 * 60_000 },
    ...{ maxParallelHashes: 2, hashWaitMs: 5_000 },
  };

  it('reads and changes the tree of the chosen tenant, until the membership ends', async () => {
    const { db, authDb } = seeded;
    const auth = await createBetterAuthPort(authDb, SETTINGS, {
      hashing: {
        hash: (password) => Promise.resolve(digest(password)),
        verify: ({ hash, password }) => Promise.resolve(hash === digest(password)),
      },
    });
    const tenant = tenantOf('acme_demo');
    const system = () =>
      issueTenantContext(db, {
        tenantId: TenantId.parse(tenant.id),
        actor: { type: 'system', name: 'test' },
        requestId: newId(),
      });
    const email = `${newId()}@example.test`;
    const password = new Secret(randomBytes(18).toString('base64url'));
    const { id: userId } = await authDb.withAuthTx((tx) =>
      createUser(tx, { email, displayName: 'Synthetic Person' }),
    );
    await finishUser({ db: authDb, auth }, userId, password);
    const added = system();
    const membership = await db.withTenantTx(added, (tx) =>
      createMembership(tx, added, { tenantId: added.tenantId, userId }),
    );

    const parts = sessionParts({ db, authDb, auth, log: () => undefined });
    const served = (policy: PolicyPort) =>
      buildServer({
        routes: collectRoutes(routePackages({ ping: () => db.ping(), sessions: parts.sessions })),
        ports: { ...parts.ports, policy, db, log: () => undefined },
        config: CONFIG,
      });
    const [asMember, asManager] = [served(interim()), served(allowAll)];
    let cookie = '';
    const ask = async (
      app: typeof asMember,
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      payload?: object,
    ) => {
      const reply = await app.inject({
        ...{ method, url: `/api/v1${url}` },
        ...(payload && { payload }),
        headers: { origin: ORIGIN, ...(cookie && { cookie }) },
      });
      const set = [reply.headers['set-cookie'] ?? []].flat()[0];
      if (set) cookie = set.split(';')[0] ?? '';
      return reply;
    };
    const tree = () => ask(asMember, 'GET', '/organization/tree');
    const create = (app: typeof asMember, name: string) =>
      ask(app, 'POST', '/organization/nodes', {
        ...{ type: 'team', parentId: nodeOf('acme_demo', 'Saha'), name },
      });

    expect((await tree()).statusCode).toBe(401);
    expect((await create(asManager, 'Nobody')).statusCode).toBe(401);
    const signIn = { email, password: password.reveal() };
    expect((await ask(asMember, 'POST', '/session', signIn)).statusCode).toBe(200);
    const chosen = { membershipId: membership.id };
    expect((await ask(asMember, 'PUT', '/session/active-tenant', chosen)).statusCode).toBe(200);

    const read = await tree();
    expect(read.statusCode).toBe(200);
    expect(read.json<{ nodes: Node[] }>().nodes.map(({ id }) => id)).toContain(
      nodeOf('acme_demo', 'Saha'),
    );
    expect((await create(asMember, 'By A Member')).statusCode).toBe(403);
    const made = await create(asManager, 'By Session');
    expect(made.statusCode).toBe(200);
    const event = (await stored('acme_demo')).events.at(-1);
    expect(event).toEqual({
      ...{ action_key: 'organization.node.create', outcome: 'succeeded' },
      actor_id: membership.id,
    });

    const ended = system();
    await db.withTenantTx(ended, (tx) =>
      setMembershipStatus(tx, ended, membership.id, 1, 'inactive'),
    );
    const before = await stored('acme_demo');
    expect((await tree()).statusCode).toBe(403);
    expect((await create(asManager, 'After')).statusCode).toBe(403);
    expect((await stored('acme_demo')).nodes).toEqual(before.nodes);
    await Promise.all([asMember.close(), asManager.close()]);
  });
});
