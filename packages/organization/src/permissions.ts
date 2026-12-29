import { definePermissions } from '@aibos/authz';

export const organizationPermissions = definePermissions({
  module: 'organization',
  entities: [
    {
      resource: 'node',
      table: 'app.org_node',
      // A node has no owner and no owning node: it is the tree that the other scopes are read from.
      // A role assignment can still be bound to a subtree (ADR-0020).
      scopes: ['organization'],
      actions: [
        { action: 'read', effect: 'read', description: 'Read the organization tree' },
        {
          action: 'manage',
          effect: 'write',
          description: 'Create, rename, move and archive organization nodes',
        },
      ],
    },
  ],
});
