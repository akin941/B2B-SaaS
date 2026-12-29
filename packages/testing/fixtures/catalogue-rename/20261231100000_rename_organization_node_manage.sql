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
-- A task that has grants moves or removes them here, in the same transaction, and says which.
