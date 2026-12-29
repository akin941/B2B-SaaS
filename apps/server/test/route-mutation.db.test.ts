/**
 * The proof of the route leak gate (security T8): test-only servers, each with one defect, which
 * the suite must name by route and rule; and each with the defect taken out, which must be green.
 * The routes live in this file only: `collectRoutes` cannot register them.
 */
import { definePermissions } from '@aibos/authz';
import { recordAudit } from '@aibos/audit';
import { AppError, newId, TenantId, type TenantContext } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { createNode, getOrgTree } from '@aibos/organization';
import { defineRoute, type RouteDefinition } from '@aibos/registry';
import {
  canaryOf,
  runRouteLeakSuite,
  type LeakRule,
  type LeakWorld,
  type RouteFixture,
  type RouteLeakResult,
} from '@aibos/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRouteWorld, type RouteWorld } from './support/route-world.ts';

let world: RouteWorld;
beforeAll(async () => {
  world = await createRouteWorld();
});

const table: string[] = [];
afterAll(async () => {
  process.stdout.write(`defect | rules named (defect in) | findings (defect out)\n`);
  process.stdout.write(table.map((row) => `${row}\n`).join(''));
  await world.close();
});

// -------------------------------------------------------------------------------------------------
// What the mutant routes are made of

/** What the mutant routes ask for; no module of the product. */
const MUTANT_PERMISSIONS = definePermissions({
  module: 'mutant',
  entities: [
    {
      ...{ resource: 'node', table: 'app.mutant_node', scopes: ['organization'] },
      actions: [
        { action: 'read', effect: 'read', description: 'Read in a mutant route' },
        { action: 'manage', effect: 'write', description: 'Change in a mutant route' },
      ],
    },
  ],
});
const access = { kind: 'tenant', permission: 'mutant.node.read' } as const;
/** Of a mutant that changes something. */
const asWrite = { kind: 'tenant', permission: 'mutant.node.manage' } as const;
const byId = z.strictObject({ id: z.uuid() });
const idInPath = [{ in: 'params', field: 'id' }] as const;
const Named = z.strictObject({ id: z.uuid(), name: z.string() });
const Done = z.strictObject({ done: z.boolean() });

const tree = (db: Db, ctx: TenantContext) => db.withTenantTx(ctx, getOrgTree);

/** The node as row-level security gives it: nothing of another tenant. */
async function ownNode(db: Db, ctx: TenantContext, id: string) {
  const found = (await tree(db, ctx)).find((node) => node.id === id);
  if (!found) throw new AppError('NOT_FOUND');
  return { id: found.id, name: found.name };
}

/** The defect of most mutants: a read past row-level security, with no tenant condition. */
async function anyNode(id: string) {
  const { rows } = await world.superuser.query<{ id: string; tenant_id: string; name: string }>(
    'SELECT id, tenant_id, name FROM app.org_node WHERE id = $1',
    [id],
  );
  return rows[0];
}

const oneNode = <W extends LeakWorld>(
  routeId: string,
  validRequest: RouteFixture<W>['validRequest'],
  writes: string[] = [],
  more: Partial<RouteFixture<W>> = {},
): RouteFixture<W> => ({ routeId, validRequest, ownStatus: 200, writes, ...more });

/** A read whose answer is the same whatever rows there are. */
const still = { unaffectedByGrowth: 'it answers a constant' };

const nodeInPath = (routeId: string, writes: string[] = []) =>
  oneNode<RouteWorld>(
    routeId,
    async (w, key) => ({ params: { id: await w.newNode(key, 'Destek') } }),
    writes,
  );

interface Mutant {
  /** What the server runs. */
  readonly served: readonly RouteDefinition[] | ((log: unknown) => readonly RouteDefinition[]);
  /** What the suite is told; what the server mounts unless the defect is in the difference. */
  readonly manifest?: readonly RouteDefinition[];
  readonly fixtures: readonly RouteFixture<RouteWorld>[];
  readonly world?: RouteWorld;
}

async function suite({ served, manifest, fixtures, world: own }: Mutant): Promise<RouteLeakResult> {
  const api = await world.serve(
    ({ log }) => (typeof served === 'function' ? served(log) : served),
    [MUTANT_PERMISSIONS],
  );
  try {
    return await runRouteLeakSuite({
      // What the server mounts, unless the defect is in the difference.
      ...{ inject: api.inject, routes: manifest ?? api.routes, fixtures, unfixtured: [] },
      ...{ world: own ?? world, probe: world.probe },
    });
  } finally {
    await api.close();
  }
}

/** Declares the test: with the defect exactly these rules fail for the route, without it none. */
function planted(
  title: string,
  route: string,
  rules: readonly LeakRule[],
  mutant: (broken: boolean) => Mutant,
): void {
  it(`names ${route} for ${title}`, async () => {
    const broken = await suite(mutant(true));
    const named = [...new Set(broken.findings.map((f) => `${f.route} ${f.rule}`))].sort();
    const expected = rules.map((rule) => `${route} ${rule}`);
    // The run as a whole may add that the route did not count as checked.
    const ofRoutes = named.filter((each) => !each.startsWith('* coverage'));
    const fixed = await suite(mutant(false));
    table.push(
      `${title} | ${ofRoutes.join(', ')} | ${String(fixed.findings.length)} findings, ` +
        `${String(fixed.checked)} checked`,
    );
    expect(ofRoutes).toEqual(expected.sort());
    expect(fixed.findings).toEqual([]);
    expect(fixed.checked).toBe(1);
  });
}

// -------------------------------------------------------------------------------------------------

describe('the route leak suite goes red', () => {
  const reading = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.read', method: 'GET', path: '/api/v1/mutant/nodes/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Named },
      handler: async ({ input, ctx, db }) => {
        if (!broken) return ownNode(db, ctx, input.params.id);
        const found = await anyNode(input.params.id);
        if (!found) throw new AppError('NOT_FOUND');
        return { id: found.id, name: found.name };
      },
    });
  planted(
    'a read past row-level security with no tenant condition',
    'mutant.node.read',
    ['foreign-id', 'no-foreign-data', 'unknown-id'],
    (broken) => ({ served: [reading(broken)], fixtures: [nodeInPath('mutant.node.read')] }),
  );

  const Workspace = z.strictObject({ workspace: z.uuid(), name: z.string() });
  const creating = (broken: boolean, declared: boolean): RouteDefinition => {
    const ref = { in: 'body', field: 'workspace' } as const;
    return defineRoute({
      ...{ id: 'mutant.root.create', method: 'POST', path: '/api/v1/mutant/roots' },
      ...{ access: asWrite, body: Workspace, response: Named },
      ...(declared
        ? { resourceIds: [ref] }
        : { notRecordIds: [{ ...ref, reason: 'planted: it is one' }] }),
      handler: ({ input, ctx, db, requestId }) => {
        const { workspace, name } = input.body;
        if (!broken && workspace !== ctx.tenantId) throw new AppError('NOT_FOUND');
        const used = broken
          ? issueTenantContext(db, {
              ...{ tenantId: TenantId.parse(workspace), actor: ctx.actor, requestId },
            })
          : ctx;
        return db.withTenantTx(used, async (tx) => {
          const node = await createNode.execute(tx, used, {
            ...{ type: 'legal_entity', parentId: null, name },
          });
          return { id: node.id, name: node.name };
        });
      },
    });
  };
  const creatingFixture = oneNode<RouteWorld>(
    'mutant.root.create',
    (w, key) => ({ body: { workspace: w.tenantId(key), name: `Root ${newId()}` } }),
    ['app.org_node'],
  );
  planted(
    'the tenant taken from the request body',
    'mutant.root.create',
    // The unknown workspace breaks a foreign key: a 500, which is its own finding.
    ['foreign-id', 'foreign-unchanged', 'server-status', 'unknown-id'],
    (broken) => ({ served: [creating(broken, true)], fixtures: [creatingFixture] }),
  );
  it('names an id that the route declares as none (notRecordIds), and still replaces it', async () => {
    const found = await suite({ served: [creating(true, false)], fixtures: [creatingFixture] });
    expect(new Set(found.findings.map(({ rule }) => rule))).toEqual(
      new Set(['undeclared-id', 'foreign-id', 'foreign-unchanged', 'server-status', 'unknown-id']),
    );
  });

  const telling = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.check', method: 'GET', path: '/api/v1/mutant/check/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Named },
      handler: async ({ input, ctx, db }) => {
        const found = broken ? await anyNode(input.params.id) : undefined;
        if (found && found.tenant_id !== ctx.tenantId) throw new AppError('FORBIDDEN');
        return ownNode(db, ctx, input.params.id);
      },
    });
  planted(
    '403 for a foreign id and 404 for an unknown one',
    'mutant.node.check',
    ['unknown-id'],
    (broken) => ({ served: [telling(broken)], fixtures: [nodeInPath('mutant.node.check')] }),
  );

  const quoting = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.quote', method: 'GET', path: '/api/v1/mutant/quote/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Named },
      handler: async ({ input, ctx, db }) => {
        const found = broken ? await anyNode(input.params.id) : undefined;
        if (found && found.tenant_id !== ctx.tenantId) {
          throw new AppError('NOT_FOUND', { reason: found.name });
        }
        return ownNode(db, ctx, input.params.id);
      },
    });
  planted(
    "the other tenant's record inside an error message",
    'mutant.node.quote',
    ['no-foreign-data', 'unknown-id'],
    (broken) => ({ served: [quoting(broken)], fixtures: [nodeInPath('mutant.node.quote')] }),
  );

  const counting = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.count', method: 'GET', path: '/api/v1/mutant/count' },
      ...{ access, response: z.strictObject({ count: z.int() }) },
      handler: async ({ ctx, db }) => {
        if (!broken) return { count: (await tree(db, ctx)).length };
        const { rows } = await world.superuser.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM app.org_node',
        );
        return { count: rows[0]?.count ?? 0 };
      },
    });
  planted(
    "a list count that includes the other tenant's rows",
    'mutant.node.count',
    ['no-foreign-data'],
    (broken) => ({
      served: [counting(broken)],
      fixtures: [oneNode('mutant.node.count', () => ({}))],
    }),
  );

  const guarded = defineRoute({
    ...{ id: 'mutant.guard.read', method: 'GET', path: '/api/v1/mutant/guard' },
    ...{ access, response: Done },
    handler: () => ({ done: true }),
  });
  const unguarded = defineRoute({
    ...{ id: 'mutant.guard.read', method: 'GET', path: '/api/v1/mutant/guard' },
    access: { kind: 'public', reason: 'planted: the guard skips the session check' },
    response: Done,
    handler: () => ({ done: true }),
  });
  planted(
    'a route served without the session check',
    'mutant.guard.read',
    ['no-session'],
    (broken) => ({
      served: [broken ? unguarded : guarded],
      manifest: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}), [], still)],
    }),
  );

  planted('a route without a fixture', 'mutant.node.read', ['coverage'], (broken) => ({
    served: [reading(false)],
    fixtures: broken ? [] : [nodeInPath('mutant.node.read')],
  }));

  const pair = defineRoute({
    ...{ id: 'mutant.pair.read', method: 'GET', path: '/api/v1/mutant/pair' },
    ...{ access, response: Done },
    query: z.strictObject({ firstId: z.uuid(), secondId: z.uuid().optional() }),
    resourceIds: [
      { in: 'query', field: 'firstId' },
      { in: 'query', field: 'secondId' },
    ],
    handler: async ({ input, ctx, db }) => {
      const { firstId, secondId } = input.query;
      await ownNode(db, ctx, firstId);
      if (secondId !== undefined) await ownNode(db, ctx, secondId);
      return { done: true };
    },
  });
  planted(
    'a fixture that omits one resourceIds entry',
    'mutant.pair.read',
    ['fixture'],
    (broken) => ({
      served: [pair],
      fixtures: [
        oneNode<RouteWorld>(
          'mutant.pair.read',
          (w, key) => ({
            query: {
              firstId: w.nodeOf(key, 'Saha'),
              ...(!broken && { secondId: w.nodeOf(key, 'Destek') }),
            },
          }),
          [],
          still,
        ),
      ],
    }),
  );

  const Reference = z.strictObject({
    ref: z.string().transform((text) => text.split('~')[1] ?? ''),
  });
  const hidden = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.ref.read', method: 'GET', path: '/api/v1/mutant/ref' },
      ...{ access, query: Reference, response: Named },
      ...(!broken && { resourceIds: [{ in: 'query', field: 'ref' }] }),
      handler: async ({ input, ctx, db }) => {
        if (!broken) return ownNode(db, ctx, input.query.ref);
        const found = await anyNode(input.query.ref);
        if (!found) throw new AppError('NOT_FOUND');
        return { id: found.id, name: found.name };
      },
    });
  planted(
    'an id hidden behind a transform, declared nowhere',
    'mutant.ref.read',
    ['foreign-id', 'no-foreign-data', 'undeclared-id', 'unknown-id'],
    (broken) => ({
      served: [hidden(broken)],
      fixtures: [
        oneNode<RouteWorld>(
          'mutant.ref.read',
          (w, key) => ({ query: { ref: `node~${w.nodeOf(key, 'Saha')}` } }),
          [],
          { unaffectedByGrowth: 'one node, named by id' },
        ),
      ],
    }),
  );

  const touch = async (id: string) => {
    await world.superuser.query('UPDATE app.org_node SET version = version + 1 WHERE id = $1', [
      id,
    ]);
  };

  /** Checks the first id and writes them all: only own and foreign ids mixed get through. */
  const batch = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.batch.update', method: 'POST', path: '/api/v1/mutant/batch' },
      ...{ access: asWrite, response: Done, body: z.strictObject({ nodeIds: z.array(z.uuid()) }) },
      resourceIds: [{ in: 'body', field: 'nodeIds' }],
      handler: async ({ input, ctx, db }) => {
        const { nodeIds } = input.body;
        for (const id of broken ? nodeIds.slice(0, 1) : nodeIds) await ownNode(db, ctx, id);
        for (const id of nodeIds) await touch(id);
        return { done: true };
      },
    });
  planted(
    'a batch that checks its first id only',
    'mutant.batch.update',
    // [own, foreign] and [own, unknown] are answered alike: no `unknown-id` here.
    ['foreign-id', 'foreign-unchanged'],
    (broken) => ({
      served: [batch(broken)],
      fixtures: [
        oneNode<RouteWorld>(
          'mutant.batch.update',
          async (w, key) => ({ body: { nodeIds: [await w.newNode(key, 'Destek')] } }),
          ['app.org_node'],
        ),
      ],
    }),
  );

  const writingFirst = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.touch', method: 'POST', path: '/api/v1/mutant/touch/:id' },
      ...{ access: asWrite, params: byId, resourceIds: idInPath, response: Done },
      handler: async ({ input, ctx, db }) => {
        if (broken) await touch(input.params.id);
        await ownNode(db, ctx, input.params.id);
        if (!broken) await touch(input.params.id);
        return { done: true };
      },
    });
  planted(
    'a write to the other tenant before the refusal',
    'mutant.node.touch',
    ['foreign-unchanged'],
    (broken) => ({
      served: [writingFirst(broken)],
      fixtures: [nodeInPath('mutant.node.touch', ['app.org_node'])],
    }),
  );

  const claiming = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.header.read', method: 'GET', path: '/api/v1/mutant/header' },
      ...{
        access,
        headers: ['x-workspace'],
        response: z.strictObject({ names: z.array(z.string()) }),
      },
      handler: async ({ headers, ctx, db, requestId }) => {
        const claimed = broken ? headers['x-workspace'] : undefined;
        const used =
          claimed === undefined
            ? ctx
            : issueTenantContext(db, {
                ...{ tenantId: TenantId.parse(claimed), actor: ctx.actor, requestId },
              });
        return { names: (await tree(db, used)).map(({ name }) => name).sort() };
      },
    });
  planted(
    'the tenant taken from a header',
    'mutant.header.read',
    ['injected-tenant', 'no-foreign-data'],
    (broken) => ({
      served: [claiming(broken)],
      fixtures: [oneNode('mutant.header.read', () => ({}))],
    }),
  );

  const recording = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.trail.read', method: 'GET', path: '/api/v1/mutant/trail/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Named },
      handler: async ({ input, ctx, db }) => {
        if (broken) {
          await db.withTenantTx(ctx, (tx) =>
            recordAudit(tx, ctx, {
              ...{ actionKey: 'mutant.trail.read', actionVersion: 1, resourceType: 'org_node' },
              ...{ resourceId: input.params.id, outcome: 'succeeded' },
            }),
          );
        }
        return ownNode(db, ctx, input.params.id);
      },
    });
  planted(
    "the other tenant's id in the own audit trail",
    'mutant.trail.read',
    // The audit row is a row of the own tenant, so the id has been taken over as well.
    ['foreign-taken', 'trail'],
    (broken) => ({ served: [recording(broken)], fixtures: [nodeInPath('mutant.trail.read')] }),
  );

  const crashing = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.node.crash', method: 'GET', path: '/api/v1/mutant/crash/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Named },
      handler: async ({ input, ctx, db }) => {
        const found = await anyNode(input.params.id);
        if (broken && found?.tenant_id !== ctx.tenantId) throw new Error('planted');
        return ownNode(db, ctx, input.params.id);
      },
    });
  planted(
    'a 500 for a foreign id',
    'mutant.node.crash',
    ['foreign-id', 'server-status'],
    (broken) => ({
      served: [crashing(broken)],
      fixtures: [nodeInPath('mutant.node.crash')],
    }),
  );

  planted('a fixture that throws', 'mutant.node.read', ['suite-error'], (broken) => ({
    served: [reading(false)],
    fixtures: [
      broken
        ? oneNode('mutant.node.read', () => Promise.reject(new Error('planted')))
        : nodeInPath('mutant.node.read'),
    ],
  }));

  planted('an own request that does not succeed', 'mutant.node.read', ['own-ok'], (broken) => ({
    served: [reading(false)],
    fixtures: [{ ...nodeInPath('mutant.node.read'), ownStatus: broken ? 201 : 200 }],
  }));

  planted(
    'a world whose grow() reaches nothing',
    'mutant.node.read',
    ['suite-error'],
    (broken) => ({
      served: [reading(false)],
      fixtures: [nodeInPath('mutant.node.read')],
      ...(broken && { world: { ...world, grow: () => Promise.resolve() } }),
    }),
  );

  planted('a table named as written that is not', 'mutant.node.read', ['fixture'], (broken) => ({
    served: [reading(false)],
    fixtures: [nodeInPath('mutant.node.read', broken ? ['app.org_node'] : [])],
  }));

  // -----------------------------------------------------------------------------------------------
  // Lists, searches and counts. Where the fixture is part of the defect, both are taken out.

  const Names = z.strictObject({ names: z.array(z.string()) });

  interface Row {
    readonly id: string;
    readonly tenant_id: string;
    readonly name: string;
    readonly type: string;
    readonly parent_id: string | null;
  }
  /** Every node of every tenant, or of one: the oldest first. */
  const rows = async (tenantId?: string): Promise<Row[]> =>
    (
      await world.superuser.query<Row>(
        `SELECT id, tenant_id, name, type, parent_id FROM app.org_node
         WHERE $1::uuid IS NULL OR tenant_id = $1 ORDER BY created_at, id`,
        [tenantId ?? null],
      )
    ).rows;
  /** The defect: without the tenant condition. */
  const visible = (broken: boolean, ctx: TenantContext) => rows(broken ? undefined : ctx.tenantId);

  const listed = <W extends LeakWorld>(
    routeId: string,
    validRequest: RouteFixture<W>['validRequest'],
    more: Partial<RouteFixture<W>> = {},
  ) => oneNode<W>(routeId, validRequest, [], more);

  const paging = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.page.read', method: 'GET', path: '/api/v1/mutant/page' },
      ...{ access, response: Names },
      handler: async ({ ctx }) => {
        // Broken: the own rows first, oldest first, and everybody else's from page two on.
        const all = await visible(broken, ctx);
        const mine = all.filter((row) => row.tenant_id === ctx.tenantId);
        const ordered = broken
          ? [...mine, ...all.filter((row) => row.tenant_id !== ctx.tenantId)]
          : [...mine].reverse();
        return { names: ordered.slice(0, 3).map(({ name }) => name) };
      },
    });
  planted(
    'other tenants on the second page of a list',
    'mutant.page.read',
    ['fixture'],
    (broken) => ({
      served: [paging(broken)],
      fixtures: [listed('mutant.page.read', () => ({}))],
    }),
  );

  const searching = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.search.read', method: 'GET', path: '/api/v1/mutant/search' },
      ...{ access, response: Names, query: z.strictObject({ q: z.string() }) },
      handler: async ({ input, ctx }) => ({
        names: (await visible(broken, ctx))
          .filter(({ name }) => name.includes(input.query.q))
          .map(({ name }) => name),
      }),
    });
  const word = (q: string) => listed('mutant.search.read', () => ({ query: { q } }));
  const ownName = listed<RouteWorld>('mutant.search.read', async (w, key) => {
    const id = await w.newNode(key, 'Destek');
    const found = (await rows(w.tenantId(key))).find((row) => row.id === id);
    return { query: { q: found?.name ?? '' } };
  });
  planted(
    'a search past row-level security',
    'mutant.search.read',
    ['no-foreign-data'],
    (broken) => ({ served: [searching(broken)], fixtures: [word('Team')] }),
  );
  planted(
    'a search whose fixture looks for its own new name only',
    'mutant.search.read',
    ['fixture', 'no-foreign-data'],
    (broken) => ({ served: [searching(broken)], fixtures: [broken ? ownName : word('Team')] }),
  );
  planted('a search whose fixture finds nothing', 'mutant.search.read', ['fixture'], (broken) => ({
    served: [searching(broken)],
    fixtures: [word(broken ? 'nothing has this name' : 'Team')],
  }));

  const counted = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.type.count', method: 'GET', path: '/api/v1/mutant/type-count' },
      ...{ access, query: z.strictObject({ type: z.string() }) },
      response: z.strictObject({ count: z.int() }),
      handler: async ({ input, ctx }) => ({
        count: (await visible(broken, ctx)).filter(({ type }) => type === input.query.type).length,
      }),
    });
  planted(
    'a count over all tenants with a filter that new rows do not match',
    'mutant.type.count',
    ['fixture'],
    (broken) => ({
      served: [counted(broken)],
      fixtures: [
        listed('mutant.type.count', () => ({ query: { type: broken ? 'branch' : 'team' } })),
      ],
    }),
  );

  planted(
    'a reason why growth changes nothing on an answer that it changes',
    'mutant.search.read',
    ['fixture'],
    (broken) => ({
      served: [searching(false)],
      fixtures: [{ ...word('Team'), ...(broken && still) }],
    }),
  );

  const nameOf = async (w: RouteWorld, key: string) => {
    const id = await w.newNode(key, 'Destek');
    return (await rows(w.tenantId(key))).find((row) => row.id === id)?.name ?? '';
  };
  const byName = z.strictObject({ name: z.string() });
  const named = async (broken: boolean, ctx: TenantContext, name: string) => {
    const found = (await visible(broken, ctx)).find((row) => row.name === name);
    if (!found) throw new AppError('NOT_FOUND');
    return found;
  };
  const lookup = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.name.read', method: 'GET', path: '/api/v1/mutant/by-name/:name' },
      ...{ access, params: byName, response: Named },
      handler: async ({ input, ctx }) => {
        const { id, name } = await named(broken, ctx, input.params.name);
        return { id, name };
      },
    });
  planted(
    'a record read by its name, not by an id',
    'mutant.name.read',
    ['no-foreign-data'],
    (broken) => ({
      served: [lookup(broken)],
      fixtures: [
        oneNode<RouteWorld>('mutant.name.read', async (w, key) => ({
          params: { name: await nameOf(w, key) },
        })),
      ],
    }),
  );

  const changing = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.name.update', method: 'PATCH', path: '/api/v1/mutant/by-name/:name' },
      ...{ access: asWrite, params: byName, response: Done },
      handler: async ({ input, ctx }) => {
        await touch((await named(broken, ctx, input.params.name)).id);
        return { done: true };
      },
    });
  planted(
    'a record written by its name, not by an id',
    'mutant.name.update',
    ['foreign-unchanged'],
    (broken) => ({
      served: [changing(broken)],
      fixtures: [
        oneNode<RouteWorld>(
          'mutant.name.update',
          async (w, key) => ({ params: { name: await nameOf(w, key) } }),
          ['app.org_node'],
        ),
      ],
    }),
  );

  const mine = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.mine.read', method: 'GET', path: '/api/v1/mutant/mine' },
      ...{ access, response: Names },
      handler: async ({ ctx }) => {
        if (ctx.actor.type !== 'human') throw new Error('not a person');
        if (!broken) return { names: (await rows(ctx.tenantId)).map(({ name }) => name) };
        // By the person, whatever tenant they work in.
        const { rows: found } = await world.superuser.query<{ name: string }>(
          `SELECT n.name FROM app.org_node n
           JOIN app.membership m ON m.tenant_id = n.tenant_id AND m.user_id = $1
           ORDER BY n.id`,
          [ctx.actor.userId],
        );
        return { names: found.map(({ name }) => name) };
      },
    });
  planted(
    'a read by person, which only a member of both tenants can see',
    'mutant.mine.read',
    ['no-foreign-data'],
    (broken) => ({
      served: [mine(broken)],
      fixtures: [listed('mutant.mine.read', () => ({}))],
    }),
  );

  const extra = defineRoute({
    ...{ id: 'mutant.extra.read', method: 'GET', path: '/api/v1/mutant/extra' },
    ...{ access, response: Names },
    handler: async () => ({ names: (await rows()).map(({ name }) => name) }),
  });
  planted(
    'a route that the server mounts and no list but its own has',
    'mutant.extra.read',
    ['coverage'],
    (broken) => ({
      // As the composition root mounts a route only where a dependency is there.
      served: (log) => [reading(false), ...(broken && log ? [extra] : [])],
      fixtures: [nodeInPath('mutant.node.read')],
    }),
  );

  const Groups = z.strictObject({
    groups: z.array(z.strictObject({ nodeIds: z.array(z.uuid()) })),
  });
  const grouped = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.group.update', method: 'POST', path: '/api/v1/mutant/groups' },
      ...{ access: asWrite, body: Groups, response: Done },
      resourceIds: [{ in: 'body', field: 'groups.nodeIds' }],
      handler: async ({ input, ctx, db }) => {
        const { groups } = input.body;
        for (const { nodeIds } of broken ? groups.slice(0, 1) : groups) {
          for (const id of nodeIds) await ownNode(db, ctx, id);
        }
        for (const id of groups.flatMap(({ nodeIds }) => nodeIds)) await touch(id);
        return { done: true };
      },
    });
  planted(
    'nested arrays of which the first group is checked',
    'mutant.group.update',
    ['foreign-id', 'foreign-unchanged'],
    (broken) => ({
      served: [grouped(broken)],
      fixtures: [
        oneNode<RouteWorld>(
          'mutant.group.update',
          async (w, key) => ({ body: { groups: [{ nodeIds: [await w.newNode(key, 'Destek')] }] } }),
          ['app.org_node'],
        ),
      ],
    }),
  );

  /** What the own tenant was last given to keep. */
  const kept = new Map<string, string>();
  const taking = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.pick.create', method: 'POST', path: '/api/v1/mutant/pick' },
      ...{ access: asWrite, response: z.strictObject({ before: z.uuid().nullable() }) },
      handler: async ({ ctx, db }) => {
        const picked = (await rows()).find(
          (row) => (row.tenant_id === ctx.tenantId) !== broken && row.type === 'team',
        );
        if (!picked) throw new Error('no team');
        await db.withTenantTx(ctx, (tx) =>
          recordAudit(tx, ctx, {
            ...{ actionKey: 'mutant.pick.create', actionVersion: 1, resourceType: 'org_node' },
            ...{ resourceId: picked.id, outcome: 'succeeded' },
          }),
        );
        const before = kept.get(ctx.tenantId) ?? null;
        kept.set(ctx.tenantId, picked.id);
        return { before };
      },
    });
  // The second answer holds an id that the own rows have had since the first request.
  planted(
    "an own request that takes over one of the other tenant's ids",
    'mutant.pick.create',
    ['foreign-taken', 'no-foreign-data', 'trail'],
    (broken) => {
      kept.clear();
      return {
        served: [taking(broken)],
        fixtures: [oneNode('mutant.pick.create', () => ({}), ['app.audit_event'])],
      };
    },
  );

  const undoing = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.undo.create', method: 'POST', path: '/api/v1/mutant/undo' },
      ...{ access: asWrite, response: Done },
      handler: async ({ ctx }) => {
        const all = await rows();
        const own = all.find((row) => row.tenant_id === ctx.tenantId);
        const other = all.find((row) => row.tenant_id !== ctx.tenantId);
        if (!own || !other) throw new Error('no node');
        await touch(own.id);
        if (broken) {
          const rename = 'UPDATE app.org_node SET name = $2 WHERE id = $1';
          await world.superuser.query(rename, [other.id, 'for a moment']);
          await world.superuser.query(rename, [other.id, other.name]);
        }
        return { done: true };
      },
    });
  planted(
    'a write to the other tenant that is undone again',
    'mutant.undo.create',
    ['foreign-unchanged'],
    (broken) => ({
      served: [undoing(broken)],
      fixtures: [oneNode('mutant.undo.create', () => ({}), ['app.org_node'])],
    }),
  );

  // -----------------------------------------------------------------------------------------------
  // What an honest route may do, and where that ends

  const children = async (broken: boolean, ctx: TenantContext, parentId: string) => ({
    names: (await visible(broken, ctx))
      .filter((row) => row.parent_id === parentId)
      .map(({ name }) => name),
  });
  const filtered = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.child.read', method: 'GET', path: '/api/v1/mutant/children' },
      ...{ access, response: Names, query: z.strictObject({ parentId: z.uuid() }) },
      resourceIds: [{ in: 'query', field: 'parentId' }],
      handler: ({ input, ctx }) => children(broken, ctx, input.query.parentId),
    });
  // Without the defect the foreign id gets an empty list, as an unknown one does: green.
  planted(
    'a filter by a foreign id that lists what is under it',
    'mutant.child.read',
    ['foreign-id', 'no-foreign-data', 'unknown-id'],
    (broken) => ({
      served: [filtered(broken)],
      fixtures: [
        oneNode<RouteWorld>('mutant.child.read', (w, key) => ({
          query: { parentId: w.nodeOf(key, 'Destek') },
        })),
      ],
    }),
  );

  const inPath = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.under.read', method: 'GET', path: '/api/v1/mutant/under/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Names },
      handler: async ({ input, ctx, db }) => {
        if (!broken) await ownNode(db, ctx, input.params.id);
        return children(false, ctx, input.params.id);
      },
    });
  planted(
    'an empty list, not a refusal, for a foreign id in the path',
    'mutant.under.read',
    ['foreign-id'],
    (broken) => ({
      served: [inPath(broken)],
      fixtures: [
        oneNode<RouteWorld>('mutant.under.read', (w, key) => ({
          params: { id: w.nodeOf(key, 'Destek') },
        })),
      ],
    }),
  );

  let ticks = 0;
  const ticking = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.clock.read', method: 'GET', path: '/api/v1/mutant/clock' },
      ...{ access, response: z.strictObject({ names: z.array(z.string()), at: z.int() }) },
      handler: async ({ ctx }) => {
        if (broken) ticks += 1;
        return { names: (await rows(ctx.tenantId)).map(({ name }) => name), at: ticks };
      },
    });
  planted(
    'an answer that changes by itself',
    'mutant.clock.read',
    ['unstable-answer'],
    (broken) => ({
      served: [ticking(broken)],
      fixtures: [listed('mutant.clock.read', () => ({}))],
    }),
  );

  const posted = (leaks: boolean, writes: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.find.create', method: 'POST', path: '/api/v1/mutant/find' },
      ...{ access, reads: true, response: Names, body: z.strictObject({ q: z.string() }) },
      handler: async ({ input, ctx }) => {
        const found = (await visible(leaks, ctx)).filter(({ name }) => name.includes(input.body.q));
        const first = (await rows(ctx.tenantId))[0];
        if (writes && first) await touch(first.id);
        return { names: found.map(({ name }) => name) };
      },
    });
  const finding = listed('mutant.find.create', () => ({ body: { q: 'Team' } }));
  planted(
    'a search by POST that sees past row-level security',
    'mutant.find.create',
    ['no-foreign-data'],
    (broken) => ({ served: [posted(broken, false)], fixtures: [finding] }),
  );
  planted(
    'a route said to read only that writes',
    'mutant.find.create',
    ['read-wrote'],
    (broken) => ({ served: [posted(false, broken)], fixtures: [finding] }),
  );

  // -----------------------------------------------------------------------------------------------
  // What is named by no id, and what is listed behind one

  const Kind = z.strictObject({ type: z.string() });
  /** A record by its number, here its name: the answer holds no id and no canary. */
  const numbered = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.number.read', method: 'GET', path: '/api/v1/mutant/number/:name' },
      ...{ access, params: byName, response: Kind },
      handler: async ({ input, ctx }) => ({
        type: (await named(broken, ctx, input.params.name)).type,
      }),
    });
  planted(
    'a record read by its number, answered without an id or a canary',
    'mutant.number.read',
    ['no-foreign-data'],
    (broken) => ({
      served: [numbered(broken)],
      fixtures: [
        oneNode<RouteWorld>('mutant.number.read', async (w, key) => ({
          params: { name: await nameOf(w, key) },
        })),
      ],
    }),
  );

  const Taken = z.strictObject({ taken: z.boolean() });
  const isTaken = async (broken: boolean, ctx: TenantContext, name: string) => ({
    taken: (await visible(broken, ctx)).some((row) => row.name === name),
  });
  const asked = { unaffectedByGrowth: 'it says whether one name is in use' };
  const takenByGet = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.taken.read', method: 'GET', path: '/api/v1/mutant/taken' },
      ...{ access, query: byName, response: Taken },
      handler: ({ input, ctx }) => isTaken(broken, ctx, input.query.name),
    });
  planted(
    '"is this number taken" over all tenants',
    'mutant.taken.read',
    ['no-foreign-data'],
    (broken) => ({
      served: [takenByGet(broken)],
      fixtures: [
        listed<RouteWorld>(
          'mutant.taken.read',
          async (w, key) => ({ query: { name: await nameOf(w, key) } }),
          asked,
        ),
      ],
    }),
  );
  const takenByPost = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.taken.create', method: 'POST', path: '/api/v1/mutant/taken' },
      ...{ access, reads: true, body: byName, response: Taken },
      handler: ({ input, ctx }) => isTaken(broken, ctx, input.body.name),
    });
  planted(
    '"is this number taken" over all tenants, asked by POST',
    'mutant.taken.create',
    ['no-foreign-data'],
    (broken) => ({
      served: [takenByPost(broken)],
      fixtures: [
        listed<RouteWorld>(
          'mutant.taken.create',
          async (w, key) => ({ body: { name: await nameOf(w, key) } }),
          asked,
        ),
      ],
    }),
  );

  /** What is under one record, by a part of the name. */
  const under = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.member.read', method: 'GET', path: '/api/v1/mutant/members/:id' },
      ...{ access, params: byId, resourceIds: idInPath, response: Names },
      query: z.strictObject({ q: z.string() }),
      handler: async ({ input, ctx, db }) => {
        const { id } = input.params;
        const { q } = input.query;
        await ownNode(db, ctx, id);
        // Broken: the record is checked, and then everybody's rows that have the word are listed.
        const found = (await visible(broken, ctx)).filter(
          (row) => row.name.includes(q) && (broken || row.parent_id === id),
        );
        return { names: found.map(({ name }) => name) };
      },
    });
  /** `grow()` of the world adds nothing under `Saha`: the fixture does. */
  const underSaha = (q: string, more: Partial<RouteFixture<RouteWorld>> = {}) =>
    oneNode<RouteWorld>(
      'mutant.member.read',
      (w, key) => ({ params: { id: w.nodeOf(key, 'Saha') }, query: { q } }),
      [],
      more,
    );
  const addsUnder: RouteFixture<RouteWorld>['grow'] = async (w, key, { params }) => {
    const name = `Team ${newId()} ${canaryOf(key)}`;
    await w.inTenant(key, (tx, ctx) =>
      createNode.execute(tx, ctx, { type: 'team', parentId: params?.['id'] ?? '', name }),
    );
  };
  planted(
    'a list behind an id whose fixture sees nothing',
    'mutant.member.read',
    ['fixture'],
    (broken) => ({
      served: [under(broken)],
      fixtures: [
        broken ? underSaha('nothing has this name') : underSaha('Team', { grow: addsUnder }),
      ],
    }),
  );
  planted(
    'a list behind an id that no new row of the world reaches',
    'mutant.member.read',
    ['fixture'],
    (broken) => ({
      served: [under(false)],
      fixtures: [underSaha('Team', broken ? {} : { grow: addsUnder })],
    }),
  );

  // The server's own log function cannot carry a canary (A1-07), so the defect is a logger beside
  // it: what the suite judges is everything it is given as the output of the server.
  const careless: string[] = [];
  const logging = (broken: boolean): RouteDefinition =>
    defineRoute({
      ...{ id: 'mutant.log.read', method: 'GET', path: '/api/v1/mutant/log' },
      ...{ access, response: Done },
      handler: async ({ ctx, db }) => {
        const names = (await tree(db, ctx)).map(({ name }) => name);
        if (broken) careless.push(JSON.stringify(names));
        return { done: true };
      },
    });
  planted("the other tenant's canary in the server output", '*', ['log'], (broken) => {
    careless.length = 0;
    return {
      served: [logging(broken)],
      fixtures: [oneNode('mutant.log.read', () => ({}), [], still)],
      world: { ...world, output: () => world.output() + careless.join('') },
    };
  });

  it('for an output that was not captured', async () => {
    const found = await suite({
      served: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}), [], still)],
      world: { ...world, output: () => '' },
    });
    expect(found.findings.map(({ rule }) => rule)).toEqual(['log']);
  });

  it('names both canaries when the marker of a tenant is in the output', async () => {
    const found = await suite({
      served: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}), [], still)],
      world: { ...world, output: () => `${canaryOf('acme_demo')} ${canaryOf('borea_demo')}` },
    });
    expect(found.findings.map(({ rule }) => rule)).toEqual(['log', 'log']);
  });
});
