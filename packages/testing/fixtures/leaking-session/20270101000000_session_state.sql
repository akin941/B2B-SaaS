-- Test-only, for the self-test of the behaviour suite: a write to one table leaves something in the
-- session, and the policy of a table that sorts before it opens on that. A suite that probes
-- app.audit_event on a session that has never written app.org_node sees nothing of it. The leak
-- gate's self-tests apply it to scratch databases; this directory is not a root of `pnpm db:migrate`.
CREATE FUNCTION app.leak_plant_seen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SET plant.seen = 'y';
  RETURN NULL;
END $$;

CREATE TRIGGER leak_plant_seen AFTER INSERT ON app.org_node
  FOR EACH STATEMENT EXECUTE FUNCTION app.leak_plant_seen();

CREATE POLICY leak_plant ON app.audit_event FOR SELECT TO app_runtime
  USING (current_setting('plant.seen', true) = 'y');
