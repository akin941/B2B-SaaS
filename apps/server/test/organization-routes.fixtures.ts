/** Route leak fixtures of the organization tree, beside its route tests. */
import type { RouteFixture } from '@aibos/testing';
import { randomBytes } from 'node:crypto';
import type { RouteWorld } from './support/route-world.ts';

const name = () => `Name ${randomBytes(6).toString('hex')}`;
const TREE_WRITES = ['app.org_node', 'app.audit_event'];

export const organizationFixtures: readonly RouteFixture<RouteWorld>[] = [
  {
    routeId: 'organization.tree.read',
    validRequest: () => ({ query: { includeArchived: 'true' } }),
    ownStatus: 200,
    writes: [],
  },
  {
    routeId: 'organization.node.create',
    validRequest: (world, key) => ({
      body: { type: 'team', parentId: world.nodeOf(key, 'Destek'), name: name() },
    }),
    ownStatus: 200,
    writes: TREE_WRITES,
  },
  {
    routeId: 'organization.node.rename',
    validRequest: async (world, key) => ({
      params: { id: await world.newNode(key, 'Destek') },
      body: { expectedVersion: 1, name: name() },
    }),
    ownStatus: 200,
    writes: TREE_WRITES,
  },
  {
    routeId: 'organization.node.move',
    validRequest: async (world, key) => ({
      params: { id: await world.newNode(key, 'Destek') },
      body: { expectedVersion: 1, newParentId: world.nodeOf(key, 'Saha') },
    }),
    ownStatus: 200,
    writes: TREE_WRITES,
  },
  {
    routeId: 'organization.node.archive',
    validRequest: async (world, key) => ({
      params: { id: await world.newNode(key, 'Destek') },
      body: { expectedVersion: 1 },
    }),
    ownStatus: 200,
    writes: TREE_WRITES,
  },
];
