-- contract: 20261222100200_membership.sql covers trigger app.membership.membership_keeps_owner -- the previous version assigns no role, so it deactivates no owner and the trigger returns at once
-- A tenant that has an owner keeps one: an active internal member, of an active account, who holds
-- the preset `owner` for the whole tenant. Held in the database, because two writers can take the
-- last one away: the removal of an assignment (packages/authz) and the deactivation of a membership
-- (packages/identity). A tenant that never had an owner is not forced to have one here.
--
-- Not held: the deactivation of a person's account (app.app_user, by app_auth), which is global and
-- must always be possible.
-- Waiting for the tables makes every later statement on them wait too: give up after 2 seconds.
SET LOCAL lock_timeout = '2s';

-- The topic of 20261229100000_tenant_topic_lock.sql, with one more.
CREATE OR REPLACE FUNCTION app.try_lock_tenant_topic(topic pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  tenant pg_catalog.text := pg_catalog.current_setting('app.tenant_id', true);
BEGIN
  IF topic IS NULL OR topic NOT IN ('organization.tree', 'authz.roles') THEN
    RAISE EXCEPTION 'an unknown lock topic' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF tenant IS NULL OR tenant = '' THEN
    RAISE EXCEPTION 'a tenant is required' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- Until the transaction ends. Never waits: whoever asks holds a connection that all tenants share.
  RETURN pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended(topic || ':' || tenant::pg_catalog.uuid::pg_catalog.text, 0));
END
$$;

-- Runs after the row has gone or changed, as the writer. Every statement in it takes a new
-- snapshot, so what another removal committed before the lock was taken is seen.
CREATE FUNCTION app.keep_tenant_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  member pg_catalog.uuid;
BEGIN
  -- Whether what is taken away is an owner's: an assignment for the whole tenant of an active
  -- member. Also where the account is disabled: it may be enabled again, and taking the last such
  -- assignment would leave nothing to come back to.
  IF TG_TABLE_NAME = 'role_assignment' THEN
    member := OLD.membership_id;
    IF OLD.org_node_id IS NOT NULL OR NOT EXISTS (
      SELECT FROM app.role AS r
      JOIN app.membership AS m ON m.tenant_id = r.tenant_id AND m.id = OLD.membership_id
      WHERE r.tenant_id = OLD.tenant_id AND r.id = OLD.role_id AND r.preset_key = 'owner'
        AND m.status = 'active' AND m.type = 'internal'
    ) THEN
      RETURN NULL;
    END IF;
  ELSE
    member := OLD.id;
    IF NOT EXISTS (
      SELECT FROM app.role_assignment AS a
      JOIN app.role AS r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
      WHERE a.tenant_id = OLD.tenant_id AND a.membership_id = OLD.id AND a.org_node_id IS NULL
        AND r.preset_key = 'owner'
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  -- An older snapshot could hide what a concurrent removal has committed.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'the owner of a tenant is removed under read committed alone'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- One removal of an owner of a tenant at a time, until the transaction ends.
  IF NOT app.try_lock_tenant_topic('authz.roles') THEN
    RAISE EXCEPTION 'another change of the roles of this tenant is running'
      USING ERRCODE = 'lock_not_available', CONSTRAINT = 'tenant_owner_busy';
  END IF;
  -- The one who remains is locked until the end too, so that no deactivation takes them meanwhile.
  PERFORM 1
    FROM app.role_assignment AS a
    JOIN app.role AS r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
    JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
    JOIN app.app_user AS u ON u.id = m.user_id
    WHERE a.tenant_id = OLD.tenant_id AND a.org_node_id IS NULL AND r.preset_key = 'owner'
      AND m.id <> member AND m.status = 'active' AND m.type = 'internal' AND u.status = 'active'
    LIMIT 1
    FOR SHARE OF m SKIP LOCKED;
  IF NOT FOUND THEN
    -- There, and its row locked by another writer: whether it stays is not known yet.
    IF EXISTS (
      SELECT FROM app.role_assignment AS a
      JOIN app.role AS r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
      JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
      JOIN app.app_user AS u ON u.id = m.user_id
      WHERE a.tenant_id = OLD.tenant_id AND a.org_node_id IS NULL AND r.preset_key = 'owner'
        AND m.id <> member AND m.status = 'active' AND m.type = 'internal' AND u.status = 'active'
    ) THEN
      RAISE EXCEPTION 'the remaining owner of this tenant is being changed'
        USING ERRCODE = 'lock_not_available', CONSTRAINT = 'tenant_owner_busy';
    END IF;
    RAISE EXCEPTION 'a tenant keeps an active member who holds the owner role for all of it'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'tenant_last_owner';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.keep_tenant_owner() FROM PUBLIC, app_runtime, app_auth;

-- None of them runs for app_auth, which writes neither table (the leak gate's allow-list holds it to
-- that) and cannot read what the function reads.
CREATE TRIGGER role_assignment_keeps_owner AFTER DELETE ON app.role_assignment
  FOR EACH ROW WHEN (current_user <> 'app_auth' AND OLD.org_node_id IS NULL)
  EXECUTE FUNCTION app.keep_tenant_owner();
-- Moved from the whole tenant to a subtree.
CREATE TRIGGER role_assignment_move_keeps_owner AFTER UPDATE OF org_node_id ON app.role_assignment
  FOR EACH ROW WHEN (
    current_user <> 'app_auth' AND OLD.org_node_id IS NULL AND NEW.org_node_id IS NOT NULL
  )
  EXECUTE FUNCTION app.keep_tenant_owner();
CREATE TRIGGER membership_keeps_owner AFTER UPDATE OF status, type ON app.membership
  FOR EACH ROW WHEN (
    current_user <> 'app_auth' AND OLD.status = 'active' AND OLD.type = 'internal'
    AND (NEW.status <> 'active' OR NEW.type <> 'internal')
  )
  EXECUTE FUNCTION app.keep_tenant_owner();
