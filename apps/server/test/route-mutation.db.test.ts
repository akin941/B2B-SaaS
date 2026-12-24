/**
 * The proof of the route leak gate (security T8): test-only servers, each with one defect, which
 * the suite must name by route and rule; and each with the defect taken out, which must be green.
 * The routes live in this file only: `collectRoutes` cannot register them.
 */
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

const access = { kind: 'tenant', permission: 'mutant.node.read' } as const;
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
): RouteFixture<W> => ({ routeId, validRequest, ownStatus: 200, writes });

const nodeInPath = (routeId: string, writes: string[] = []) =>
  oneNode<RouteWorld>(
    routeId,
    async (w, key) => ({ params: { id: await w.newNode(key, 'Destek') } }),
    writes,
  );

interface Mutant {
  /** What the server runs. */
  readonly served: readonly RouteDefinition[];
  /** What the suite is told; the served routes unless the defect is in the difference. */
  readonly manifest?: readonly RouteDefinition[];
  readonly fixtures: readonly RouteFixture<RouteWorld>[];
  readonly world?: RouteWorld;
}

async function suite({ served, manifest, fixtures, world: own }: Mutant): Promise<RouteLeakResult> {
  const api = await world.serve(() => served);
  try {
    return await runRouteLeakSuite({
      ...{ inject: api.inject, routes: manifest ?? served, fixtures, unfixtured: [] },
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
      ...{ access, body: Workspace, response: Named },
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
    'a guard that skips the session check',
    'mutant.guard.read',
    ['no-session'],
    (broken) => ({
      served: [broken ? unguarded : guarded],
      manifest: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}))],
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
        oneNode<RouteWorld>('mutant.pair.read', (w, key) => ({
          query: {
            firstId: w.nodeOf(key, 'Saha'),
            ...(!broken && { secondId: w.nodeOf(key, 'Destek') }),
          },
        })),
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
        oneNode<RouteWorld>('mutant.ref.read', (w, key) => ({
          query: { ref: `node~${w.nodeOf(key, 'Saha')}` },
        })),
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
      ...{ access, response: Done, body: z.strictObject({ nodeIds: z.array(z.uuid()) }) },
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
      ...{ access, params: byId, resourceIds: idInPath, response: Done },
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
    ['trail'],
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
      fixtures: [oneNode('mutant.log.read', () => ({}))],
      world: { ...world, output: () => world.output() + careless.join('') },
    };
  });

  it('for an output that was not captured', async () => {
    const found = await suite({
      served: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}))],
      world: { ...world, output: () => '' },
    });
    expect(found.findings.map(({ rule }) => rule)).toEqual(['log']);
  });

  it('names both canaries when the marker of a tenant is in the output', async () => {
    const found = await suite({
      served: [guarded],
      fixtures: [oneNode('mutant.guard.read', () => ({}))],
      world: { ...world, output: () => `${canaryOf('acme_demo')} ${canaryOf('borea_demo')}` },
    });
    expect(found.findings.map(({ rule }) => rule)).toEqual(['log', 'log']);
  });
});
