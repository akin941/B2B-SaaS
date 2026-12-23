-- contract: 20261222100200_membership.sql covers constraint app.membership.membership_home_node_active_fkey -- the previous version archives no node; an active member at home on an archived one is now refused
-- Waiting for the tables makes every later statement on them wait too: give up after 2 seconds.
SET LOCAL lock_timeout = '2s';
-- An active member is at home on an active node, or on none. NULL, for an inactive member, asks for
-- nothing; a NULL home_node_id is not checked at all.
ALTER TABLE app.membership ADD COLUMN home_must_be_active boolean
  GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN true END) STORED;
-- The owner checks the stored rows under FORCE row-level security and would see none: lifted here.
ALTER TABLE app.membership NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.org_node NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.membership ADD CONSTRAINT membership_home_node_active_fkey
  FOREIGN KEY (tenant_id, home_node_id, home_must_be_active)
  REFERENCES app.org_node (tenant_id, id, is_active);
ALTER TABLE app.membership FORCE ROW LEVEL SECURITY;
ALTER TABLE app.org_node FORCE ROW LEVEL SECURITY;
