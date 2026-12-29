-- contract: 20261223100000_org_node.sql covers constraint app.org_node.org_node_active_key; constraint app.org_node.org_node_parent_active_fkey -- the previous version has no service that archives a node or places one under an archived one; a statement of its own that did either is now refused
-- Waiting for the table makes every later statement on it wait too: give up after 2 seconds.
SET LOCAL lock_timeout = '2s';
-- No active node below an archived one, held by a foreign key and no trigger: an active node asks
-- for a parent that is active. NULL, for an archived node, asks for nothing.
-- (is_active is never NULL: status is not. A NOT NULL of its own would read as a new required column.)
ALTER TABLE app.org_node
  ADD COLUMN is_active boolean GENERATED ALWAYS AS (status = 'active') STORED,
  ADD COLUMN parent_must_be_active boolean
    GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN true END) STORED;
ALTER TABLE app.org_node ADD CONSTRAINT org_node_active_key UNIQUE (tenant_id, id, is_active);
-- The owner checks the stored rows under FORCE row-level security and would see none: lifted here.
ALTER TABLE app.org_node NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.org_node ADD CONSTRAINT org_node_parent_active_fkey
  FOREIGN KEY (tenant_id, parent_id, parent_must_be_active)
  REFERENCES app.org_node (tenant_id, id, is_active);
ALTER TABLE app.org_node FORCE ROW LEVEL SECURITY;
-- The tree service moves a node: its parent, and the parent's type that the foreign key and the rank
-- check read with it. Never tenant_id, id or type, and no DELETE.
GRANT UPDATE (parent_id, parent_type) ON app.org_node TO app_runtime;
