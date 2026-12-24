-- The one way app_runtime takes an advisory lock. The raw functions are revoked from it
-- (infra/compose/initdb/per-database/database.sql): with a key of its own choosing, a statement
-- could hold another tenant's lock or one of the queue's for as long as its transaction. Here the
-- key comes from the transaction's own tenant and a topic of a closed list. A new topic replaces
-- this function in a later migration, and the leak gate's pin with it.
-- Runs as app_owner, which the bootstrap gives this one lock function.
-- Every type is written with its schema: names of types are looked for in pg_temp first, even with
-- an empty search_path, and PL/pgSQL looks them up when the function runs (packages/db/README.md).
CREATE FUNCTION app.try_lock_tenant_topic(topic pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  tenant pg_catalog.text := pg_catalog.current_setting('app.tenant_id', true);
BEGIN
  IF topic IS NULL OR topic NOT IN ('organization.tree') THEN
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
REVOKE ALL ON FUNCTION app.try_lock_tenant_topic(pg_catalog.text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.try_lock_tenant_topic(pg_catalog.text) TO app_runtime;
