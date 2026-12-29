DO $$
BEGIN
  IF (SELECT xmin = pg_current_xact_id()::xid FROM pg_class WHERE oid = 'app.category'::regclass) THEN
    CREATE TABLE app.only_from_zero (id int);
  END IF;
END
$$;
