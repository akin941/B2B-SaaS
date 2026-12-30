/**
 * The world the route leak suite runs in: the two tenants of the fixture in a database of their
 * own, the server as `api` mode puts it together with a policy that allows everything (so that
 * only tenant isolation can refuse), and a signed-in person of each tenant alone. Test-only.
 */
import {
  assignRole,
  catalogueOf,
  createRole,
  definePermissions,
  type ModuleDeclaration,
  setRoleGrants,
  type PolicyPort,
} from '@aibos/authz';
import { Secret } from '@aibos/config';
import { newId, TenantId, UserId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { findMigrationRoots, withOperatorTransaction } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import { createMembership, createUser, finishUser, type AuthSettings } from '@aibos/identity';
import { createBetterAuthPort } from '@aibos/identity/better-auth';
import { createNode, renameNode } from '@aibos/organization';
import { disableModule, enableModule, setEntitlement } from '@aibos/platform';
import type { RouteDefinition } from '@aibos/registry';
import {
  canaryOf,
  growPlatformRows,
  markTenantName,
  seedDatabase,
  tenantProbe,
  type Inject,
  type LeakTenant,
  type LeakWorld,
  type TenantKey,
} from '@aibos/testing';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { startApi } from '../../src/api.ts';
import { DECLARATIONS } from '../../src/catalogue.ts';
import { writeCatalogue } from '../../src/sync-catalogue.ts';
import { logLine, type LogEntry } from '../../src/logging.ts';
import type { RouteDependencies } from '../../src/routes.ts';

export const ORIGIN = 'https://app.example.test';
const KEYS = ['acme_demo', 'borea_demo'] as const;

export const allowAll: PolicyPort = {
  assertServes: () => undefined,
  authorize: () => Promise.resolve({ allowed: true, reason: 'route leak suite' }),
};

export interface ServedApi {
  readonly inject: Inject;
  /** What the server mounts. */
  readonly routes: readonly RouteDefinition[];
  close(): Promise<void>;
}

export interface RouteWorld extends LeakWorld {
  /** Past row-level security: for planted defects only, never for the suite itself. */
  readonly superuser: Awaited<
    ReturnType<Awaited<ReturnType<typeof createScratchDatabase>>['connect']>
  >;
  readonly probe: ReturnType<typeof tenantProbe>;
  /** The server of `api` mode; `routes` replaces those of the composition root. */
  serve(
    routes?: (dependencies: RouteDependencies) => readonly RouteDefinition[],
    testPermissions?: readonly ModuleDeclaration[],
  ): Promise<ServedApi>;
  inTenant<T>(key: string, work: (tx: TenantTx, ctx: TenantContext) => Promise<T>): Promise<T>;
  tenantId(key: string): string;
  /** An org node of the fixture, by its name there (the stored one carries the canary too). */
  nodeOf(key: string, name: string): string;
  /** A new node under a node of the fixture, made with the command of the tree. */
  newNode(key: string, parentName: string): Promise<string>;
  /** The membership of the signed-in person. */
  membershipOf(key: string): string;
  /** The membership of another person of the same tenant. */
  colleagueOf(key: string): string;
  close(): Promise<void>;
}

const secretsFile = (name: string) => resolve(repositoryRoot, 'infra/compose/.secrets', name);

const unique = () => randomBytes(6).toString('hex');

/**
 * Every module of the product is core: a tenant can hold a row of neither table. The world has one
 * optional module more, so that both tables have rows of both tenants.
 */
const OPTIONAL = 'sample';
const WITH_OPTIONAL = catalogueOf([
  ...DECLARATIONS,
  definePermissions({ module: OPTIONAL, entities: [] }),
]);

export async function createRouteWorld(): Promise<RouteWorld> {
  const scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  const databaseName = scratch.name;
  const ofOwner = localConnection({ role: 'app_owner', database: databaseName });
  await writeCatalogue(ofOwner, () => undefined, WITH_OPTIONAL);
  const gate = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, via: 'pooler', database: databaseName } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    const secret = new Secret(password as string);
    return { host, port, user, database: databaseName, password: secret, poolSize: 2 };
  };
  const superuser = await scratch.connect('superuser');
  const db = await createDb(gate('app_runtime'));
  const authDb = await createAuthDb(gate('app_auth'));
  const fixture = await seedDatabase({ db, authDb });
  const output: string[] = [];
  const log = (entry: LogEntry) => output.push(logLine(entry));
  const { host = '', port = 0 } = localConnection({
    ...{ role: 'app_runtime', via: 'pooler', database: databaseName },
  });
  const env = {
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: databaseName },
    ...{ DB_USER: 'app_runtime', DB_PASSWORD_FILE: secretsFile('app_runtime_password') },
    ...{ DB_AUTH_PASSWORD_FILE: secretsFile('app_auth_password') },
    ...{ AUTH_SECRET_FILE: secretsFile('auth_secret'), AUTH_ORIGIN: ORIGIN },
    ...{ HTTP_HOST: '127.0.0.1', HTTP_PORT: '0' },
    // The suite's own limits, never a changed default: a 429 would hide what a route does.
    ...{ HTTP_SESSION_REQUESTS_PER_MINUTE: '100000', HTTP_SESSION_DENIALS_PER_MINUTE: '10000' },
  };

  const tenantRow = (key: string) => {
    const found = fixture.tenants.find((tenant) => tenant.key === key);
    if (!found) throw new Error(`no tenant ${key}`);
    return found;
  };
  const tenantId = (key: string) => tenantRow(key).id;
  const activeOf = (key: string) =>
    fixture.memberships.filter((m) => m.tenantId === tenantId(key) && m.status === 'active');
  /** A person who is a member of this tenant and of no other. */
  const onlyHere = (key: string) =>
    activeOf(key).filter(
      ({ userId }) => fixture.memberships.filter((m) => m.userId === userId).length === 1,
    );
  const memberOf = (key: string) => {
    const [member, colleague] = onlyHere(key);
    if (!member || !colleague) throw new Error(`no two members of ${key} alone`);
    return { member, colleague };
  };

  const inTenant: RouteWorld['inTenant'] = (key, work) => {
    const ctx = issueTenantContext(db, {
      tenantId: TenantId.parse(tenantId(key)),
      actor: { type: 'system', name: 'route-leak-world' },
      requestId: newId(),
    });
    return db.withTenantTx(ctx, (tx) => work(tx, ctx));
  };
  const nodeOf = (key: string, name: string): string => {
    const found = fixture.orgNodes.find((n) => n.tenantId === tenantId(key) && n.name === name);
    if (!found) throw new Error(`no node ${name}`);
    return found.id;
  };
  const newNode = async (key: string, parentName: string): Promise<string> => {
    const node = await inTenant(key, (tx, ctx) =>
      createNode.execute(tx, ctx, {
        type: 'team',
        parentId: nodeOf(key, parentName),
        name: `Team ${unique()} ${canaryOf(key)}`,
      }),
    );
    return node.id;
  };

  // The canary in every name that a route could give out: ids alone would miss a leaked name.
  for (const key of KEYS) {
    await inTenant(key, async (tx, ctx) => {
      await markTenantName(tx, canaryOf(key));
      for (const { id, tenantId: of, name } of fixture.orgNodes) {
        if (of !== tenantId(key)) continue;
        const marked = `${name} ${canaryOf(key)}`;
        await renameNode.execute(tx, ctx, { id, expectedVersion: 1, name: marked });
      }
    });
  }

  // Only passwords are set with this; nothing is signed with its secret.
  const settings: AuthSettings = {
    secret: new Secret(randomBytes(32).toString('hex')),
    ...{ origin: ORIGIN, allowInsecureLoopback: false },
    ...{ idleTimeoutMs: 60_000, absoluteTimeoutMs: 60_000 },
    ...{ maxParallelHashes: 2, hashWaitMs: 5_000 },
  };
  const auth = await createBetterAuthPort(authDb, settings);

  const servers = new Set<ServedApi>();
  const serve: RouteWorld['serve'] = async (routes, testPermissions) => {
    const api = await startApi(env, {
      log,
      ...(routes && { routes }),
      ...(testPermissions && { testPermissions }),
      ports: () => ({ policy: allowAll }),
    });
    const served: ServedApi = {
      routes: api.routes,
      inject: async ({ method, url, headers, body }) => {
        const reply = await fetch(`http://127.0.0.1:${String(api.port)}${url}`, {
          method,
          headers: { ...headers },
          ...(body !== undefined && { body }),
        });
        return {
          status: reply.status,
          headers: Object.fromEntries(reply.headers),
          body: await reply.text(),
        };
      },
      close: async () => {
        servers.delete(served);
        await api.close();
      },
    };
    servers.add(served);
    return served;
  };

  // Signing in and out as a client does.
  const main = await serve();
  const signIn = async (email: string, password: Secret, membershipId: string): Promise<string> => {
    const post = await main.inject({
      method: 'POST',
      url: '/api/v1/session',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: password.reveal() }),
    });
    const cookie = post.headers['set-cookie']?.split(';')[0];
    if (post.status !== 200 || !cookie) throw new Error(`sign-in failed for ${email}`);
    const chosen = await main.inject({
      method: 'PUT',
      url: '/api/v1/session/active-tenant',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ membershipId }),
    });
    if (chosen.status !== 200) throw new Error(`choosing the tenant failed for ${email}`);
    return cookie;
  };
  /** A password for a person of the fixture, and their address. */
  const withPassword = async (userId: string) => {
    const user = fixture.users.find(({ id }) => id === userId);
    if (!user) throw new Error('no such person');
    const password = new Secret(randomBytes(18).toString('base64url'));
    await finishUser({ db: authDb, auth }, UserId.parse(userId), password);
    return { email: user.email, password };
  };
  // A member of both tenants: a session of theirs works in one of them at a time.
  const dualId = fixture.memberships.find(
    (m) => m.tenantId === tenantId(KEYS[0]) && activeOf(KEYS[1]).some((o) => o.userId === m.userId),
  )?.userId;
  if (!dualId) throw new Error('no member of both tenants');
  const dual = await withPassword(dualId);
  const tenantOf = async (key: TenantKey): Promise<LeakTenant> => {
    const { id, userId } = memberOf(key).member;
    const { email, password } = await withPassword(userId);
    const cookie = await signIn(email, password, id);
    const ended = await signIn(email, password, id);
    const membership = activeOf(key).find((m) => m.userId === dualId);
    if (!membership) throw new Error(`the member of both tenants is not one of ${key}`);
    const both = await signIn(dual.email, dual.password, membership.id);
    const signedOut = { origin: ORIGIN, cookie: ended };
    // Proof that the session was good before it was ended.
    const read = () => main.inject({ method: 'GET', url: '/api/v1/tenant', headers: signedOut });
    if ((await read()).status !== 200) throw new Error('the session to end never worked');
    await main.inject({ method: 'DELETE', url: '/api/v1/session', headers: signedOut });
    if ((await read()).status !== 401) throw new Error('signing out did not end the session');
    return {
      key,
      tenantId: tenantId(key),
      headers: { origin: ORIGIN, cookie },
      signedOutHeaders: signedOut,
      dualHeaders: { origin: ORIGIN, cookie: both },
    };
  };
  const tenants = [await tenantOf(KEYS[0]), await tenantOf(KEYS[1])] as const;

  /** How often each tenant has grown: it is the version of its two rows of the optional module. */
  const grown = new Map<string, number>();
  /** A new grant and a new state of the optional module, or the next version of each. */
  const growLicence = async (tenantId: string): Promise<void> => {
    const version = grown.get(tenantId) ?? null;
    // The operator's write: the application cannot license itself.
    await withOperatorTransaction(ofOwner, tenantId, (tx) =>
      setEntitlement(tx, {
        ...{ moduleKey: OPTIONAL, validFrom: new Date('2026-01-01'), validTo: null },
        limits: { seats: (version ?? 0) + 1 },
        expectedVersion: version,
      }),
    );
  };
  const growModules = async (tx: TenantTx, ctx: TenantContext): Promise<void> => {
    const version = grown.get(ctx.tenantId) ?? null;
    // On after off, off after on.
    const change = version === null || version % 2 === 0 ? enableModule : disableModule;
    await change(tx, ctx, { moduleKey: OPTIONAL, expectedVersion: version });
    grown.set(ctx.tenantId, (version ?? 0) + 1);
  };

  const grow = async (key: string): Promise<void> => {
    await newNode(key, 'Destek');
    const email = `${newId()}@example.test`;
    const { id: userId } = await authDb.withAuthTx((tx) =>
      createUser(tx, { email, displayName: `Grown ${canaryOf(key)}` }),
    );
    await growLicence(tenantId(key));
    await inTenant(key, async (tx, ctx) => {
      const member = await createMembership(tx, ctx, { tenantId: ctx.tenantId, userId });
      // A role of its own with a grant, held by the new member.
      const name = `Role ${unique()} ${canaryOf(key)}`;
      const role = await createRole.execute(tx, ctx, { name });
      await setRoleGrants.execute(tx, ctx, {
        ...{ id: role.id, expectedVersion: 1 },
        grants: [{ permission: 'organization.node.read', scope: 'organization' }],
      });
      await assignRole.execute(tx, ctx, {
        ...{ membershipId: member.id, roleId: role.id, orgNodeId: null },
      });
      await growPlatformRows(tx, ctx);
      await growModules(tx, ctx);
    });
  };

  return {
    superuser,
    probe: tenantProbe(db),
    tenants,
    grow,
    output: () => output.join(''),
    serve,
    inTenant,
    tenantId,
    nodeOf,
    newNode,
    membershipOf: (key) => memberOf(key).member.id,
    colleagueOf: (key) => memberOf(key).colleague.id,
    close: async () => {
      await Promise.all([...servers].map((server) => server.close()));
      await Promise.all([db.close(), authDb.close(), superuser.end()]);
      await scratch.drop();
    },
  };
}
