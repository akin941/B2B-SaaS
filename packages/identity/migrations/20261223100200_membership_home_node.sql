-- contract: 20261222100200_membership.sql covers constraint app.membership.membership_home_node_fkey -- the column is new and NULL in every row the previous version writes, which the key accepts
-- Where in its tenant's tree a member belongs. NULL: a member can be there before the tree is.
-- Set when the membership is made; app_runtime cannot change it yet (the task that moves members
-- between nodes grants that).
ALTER TABLE app.membership ADD COLUMN home_node_id uuid;
ALTER TABLE app.membership ADD CONSTRAINT membership_home_node_fkey
  FOREIGN KEY (tenant_id, home_node_id) REFERENCES app.org_node (tenant_id, id);
