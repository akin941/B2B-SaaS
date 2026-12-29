-- Example, applied by a test alone: organization.node.manage is renamed to organization.node.edit.
-- A rename is a removal here and an addition by the synchronisation that runs after. The row stays,
-- marked: the old key can never be declared again without another migration.
-- It inserts the mark as well as setting it, so that a database that never had the key (a new
-- installation runs the migrations before its first synchronisation) refuses it like any other.
INSERT INTO app.module (key, kind) VALUES ('organization', 'core') ON CONFLICT DO NOTHING;
INSERT INTO app.permission
    (key, module_key, resource, action, effect, scopes, description, removed_at)
  VALUES ('organization.node.manage', 'organization', 'node', 'manage', 'write',
          ARRAY['organization'], 'Removed: see organization.node.edit', now())
  ON CONFLICT (key) DO UPDATE SET removed_at = now();
-- The grants of the key that goes: REMOVED here, not moved, so that nobody holds a right under a
-- name that they were not given. A preset role is offered the new one; a role of a tenant's own is
-- given it by the tenant. (To move them instead: PERMISSION_CATALOGUE.md.) The owner sees no row of
-- a tenant under forced row-level security, and the statement would do nothing without saying so.
ALTER TABLE app.role_grant NO FORCE ROW LEVEL SECURITY;
DELETE FROM app.role_grant WHERE permission_key = 'organization.node.manage';
ALTER TABLE app.role_grant FORCE ROW LEVEL SECURITY;
