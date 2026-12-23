/** The tree over HTTP. Each route opens one transaction and runs one command or query in it. */
import { defineRoute, type RouteDefinition } from '@aibos/registry';
import { z } from 'zod';
import { archiveNode, createNode, moveNode, renameNode } from './commands.ts';
import { NodeView } from './node.ts';
import { readTree } from './query.ts';

const manage = { kind: 'tenant', permission: 'organization.node.manage' } as const;
const byId = z.strictObject({ id: z.uuid() });
const inPath = { in: 'params', field: 'id' } as const;

export const organizationRoutes = (): readonly RouteDefinition[] => [
  defineRoute({
    id: readTree.id,
    method: 'GET',
    path: '/api/v1/organization/tree',
    access: { kind: 'tenant', permission: 'organization.node.read' },
    query: z.strictObject({ includeArchived: z.enum(['true', 'false']).optional() }),
    response: readTree.output,
    handler: ({ ctx, db, input }) =>
      db.withTenantTx(ctx, (tx) =>
        readTree.execute(tx, ctx, { includeArchived: input.query.includeArchived === 'true' }),
      ),
  }),
  defineRoute({
    id: createNode.id,
    method: 'POST',
    path: '/api/v1/organization/nodes',
    access: manage,
    body: createNode.input,
    resourceIds: [{ in: 'body', field: 'parentId' }],
    response: NodeView,
    handler: ({ ctx, db, input }) =>
      db.withTenantTx(ctx, (tx) => createNode.execute(tx, ctx, input.body)),
  }),
  defineRoute({
    id: renameNode.id,
    method: 'PATCH',
    path: '/api/v1/organization/nodes/:id',
    access: manage,
    params: byId,
    body: renameNode.input.omit({ id: true }),
    resourceIds: [inPath],
    response: NodeView,
    handler: ({ ctx, db, input }) =>
      db.withTenantTx(ctx, (tx) =>
        renameNode.execute(tx, ctx, { ...input.body, id: input.params.id }),
      ),
  }),
  defineRoute({
    id: moveNode.id,
    method: 'POST',
    path: '/api/v1/organization/nodes/:id/move',
    access: manage,
    params: byId,
    body: moveNode.input.omit({ id: true }),
    resourceIds: [inPath, { in: 'body', field: 'newParentId' }],
    response: NodeView,
    handler: ({ ctx, db, input }) =>
      db.withTenantTx(ctx, (tx) =>
        moveNode.execute(tx, ctx, { ...input.body, id: input.params.id }),
      ),
  }),
  defineRoute({
    id: archiveNode.id,
    method: 'POST',
    path: '/api/v1/organization/nodes/:id/archive',
    access: manage,
    params: byId,
    body: archiveNode.input.omit({ id: true }),
    resourceIds: [inPath],
    response: NodeView,
    handler: ({ ctx, db, input }) =>
      db.withTenantTx(ctx, (tx) =>
        archiveNode.execute(tx, ctx, { ...input.body, id: input.params.id }),
      ),
  }),
];
