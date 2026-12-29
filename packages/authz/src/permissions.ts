import { definePermissions } from './catalogue.ts';

export const authzPermissions = definePermissions({
  module: 'authz',
  entities: [
    {
      resource: 'role',
      table: 'app.role',
      // A role belongs to the tenant: nobody owns it and no part of the tree holds it.
      scopes: ['organization'],
      actions: [
        { action: 'read', effect: 'read', description: 'Read the roles and their grants' },
        {
          action: 'manage',
          effect: 'write',
          description: 'Create, rename, change and archive roles',
        },
      ],
    },
    {
      resource: 'assignment',
      table: 'app.role_assignment',
      // On an assignment bound to a subtree, organization means that subtree (ADR-0020).
      scopes: ['organization'],
      actions: [
        { action: 'read', effect: 'read', description: 'Read who holds which role where' },
        {
          action: 'manage',
          effect: 'write',
          description: 'Assign roles to members and take them away',
        },
      ],
    },
  ],
});
