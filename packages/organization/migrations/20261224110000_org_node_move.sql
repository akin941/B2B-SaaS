-- The tree service moves a node: its parent, and the parent's type that the foreign key and the rank
-- check read with it. Never tenant_id, id or type, and no DELETE.
GRANT UPDATE (parent_id, parent_type) ON app.org_node TO app_runtime;
