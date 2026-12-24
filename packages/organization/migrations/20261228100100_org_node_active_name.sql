-- contract: 20261223100000_org_node.sql covers constraint app.org_node.org_node_sibling_name_key; index app.org_node_sibling_name_key -- only weaker: every row the previous version may write is still accepted, and it reads nothing by this name
-- Once a name has been used again there is no way back to the old constraint.
-- Waiting for the table makes every later statement on it wait too: give up after 2 seconds.
SET LOCAL lock_timeout = '2s';
-- The name of an archived node may be used again, so only active siblings must differ. A
-- constraint cannot be partial: it becomes a unique index of the same name.
ALTER TABLE app.org_node DROP CONSTRAINT org_node_sibling_name_key;
CREATE UNIQUE INDEX org_node_sibling_name_key ON app.org_node (tenant_id, parent_id, name)
  NULLS NOT DISTINCT WHERE status = 'active';
