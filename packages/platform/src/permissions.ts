import { definePermissions } from '@aibos/authz';

export const platformPermissions = definePermissions({
  module: 'platform',
  entities: [
    {
      resource: 'tenant',
      table: 'app.tenant',
      // One record, the tenant itself: nobody owns it and no part of the tree holds it.
      scopes: ['organization'],
      actions: [{ action: 'read', effect: 'read', description: 'Read the settings of the tenant' }],
    },
  ],
});
