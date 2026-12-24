/**
 * Migrations run as the owner of the tables, and FORCE row-level security holds for the owner too:
 * without a policy of its own it sees no row. A foreign key added then is marked valid without one
 * row being checked, and an UPDATE, DELETE or INSERT … SELECT does nothing, both without an error.
 *
 * So each such table gets a policy that fails as soon as PostgreSQL plans to read or write it as
 * the owner, whatever text asked for that: the check of a foreign key on either side, a DO block, a
 * function that is called. After NO FORCE no policy applies to the owner, so nothing fails.
 *
 * One check is let through, because it has nothing to check: that of a key (MATCH SIMPLE, not
 * FULL) with a column which the same file adds, nullable, without a default and not generated. A
 * NULL there switches the key off for that row. It holds only while every row still has that NULL,
 * so the file must then not write to the table, lift FORCE on it or rewrite it.
 */
import type { ScratchDb } from '../../../packages/db/src/test-support/index.ts';

const SCHEMA = 'db_check_unseen';

/** The tables a migration can write: not the catalogs, and not the runner's own journal. */
const TABLES = `
SELECT c.oid, pg_catalog.format('%I.%I', n.nspname, c.relname) AS name, c.relfilenode,
       c.relowner, c.relrowsecurity AND c.relforcerowsecurity AS forced
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'migrations', '${SCHEMA}')`;

/**
 * The state before the file, and what watches it. `excused` holds the keys that were let through:
 * validated while a forced table of theirs would have failed it.
 */
const SETUP = `
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.tables AS ${TABLES};
-- A table of which a policy shows the owner every row is not armed.
ALTER TABLE ${SCHEMA}.tables ADD COLUMN armed boolean;
UPDATE ${SCHEMA}.tables t SET armed = t.forced AND NOT EXISTS (
  SELECT FROM pg_catalog.pg_policy p
  WHERE p.polrelid = t.oid AND p.polpermissive AND p.polcmd = '*'
    AND p.polroles && ARRAY[0, t.relowner]::oid[]
    AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) = 'true'
    AND coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), 'true') = 'true');
CREATE TABLE ${SCHEMA}.columns AS
  SELECT attrelid, attnum FROM pg_catalog.pg_attribute
  WHERE attrelid IN (SELECT oid FROM ${SCHEMA}.tables) AND attnum > 0;
CREATE TABLE ${SCHEMA}.keys AS
  SELECT oid, conrelid, false AS excused FROM pg_catalog.pg_constraint
  WHERE contype = 'f' AND convalidated;
CREATE TABLE ${SCHEMA}.done (oid oid, what text);

-- IMMUTABLE and a constant argument: the planner runs it, so an empty table fails as well.
CREATE FUNCTION ${SCHEMA}.read(name text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  context text;
  query text[];
  key smallint[];
  referencing oid;
BEGIN
  GET DIAGNOSTICS context = PG_CONTEXT;
  -- The statement that asks, right below this function: PostgreSQL's own check of a foreign key.
  query := pg_catalog.regexp_match(split_part(context, E'\\n', 2),
    '^SQL statement "SELECT (fk\\..+) FROM (?:ONLY )?(.+) fk LEFT OUTER JOIN (?:ONLY )?(.+) pk ON ');
  IF query IS NOT NULL THEN
    referencing := query[2]::regclass;
    SELECT pg_catalog.array_agg(a.attnum ORDER BY c.position) INTO key
    FROM pg_catalog.regexp_matches(query[1], 'fk\\."([^"]+)"', 'g') WITH ORDINALITY AS c(name, position)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = referencing AND a.attname = c.name[1];
    IF EXISTS (SELECT FROM ${SCHEMA}.tables t WHERE t.oid = referencing)
      AND EXISTS (
        SELECT FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = referencing AND a.attnum = ANY (key)
          AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.atthasmissing
          AND a.attgenerated = '' AND a.attidentity = ''
          AND NOT EXISTS (SELECT FROM ${SCHEMA}.columns old
                          WHERE old.attrelid = a.attrelid AND old.attnum = a.attnum))
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_constraint k
        WHERE k.conrelid = referencing AND k.confrelid = query[3]::regclass
          AND k.contype = 'f' AND k.confmatchtype = 'f' AND k.conkey = key)
    THEN
      RETURN true;
    END IF;
  END IF;
  RAISE EXCEPTION 'reads or writes % as its owner, which FORCE row-level security lets see no row; put ALTER TABLE % NO FORCE ROW LEVEL SECURITY before the statement and FORCE after it', name, name;
END $$;

-- A statement trigger fires also where no row is touched.
CREATE FUNCTION ${SCHEMA}.wrote() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO ${SCHEMA}.done VALUES (TG_RELID, 'writes to it');
  RETURN NULL;
END $$;

CREATE FUNCTION ${SCHEMA}.altered() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO ${SCHEMA}.done
  SELECT t.oid, 'lifts FORCE on it' FROM ${SCHEMA}.tables t JOIN pg_catalog.pg_class c USING (oid)
  WHERE t.forced AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  -- A disabled trigger records nothing, so disabling it counts as writing.
  INSERT INTO ${SCHEMA}.done
  SELECT g.tgrelid, 'writes to it with triggers off' FROM pg_catalog.pg_trigger g
  WHERE g.tgname LIKE '${SCHEMA}%' AND g.tgenabled = 'D';
  -- Each key once, when it is first seen validated: forced again later, it was not let through.
  INSERT INTO ${SCHEMA}.keys
  SELECT k.oid, k.conrelid, EXISTS (
    SELECT FROM ${SCHEMA}.tables t JOIN pg_catalog.pg_class c USING (oid)
    WHERE t.oid IN (k.conrelid, k.confrelid) AND t.armed
      AND c.relrowsecurity AND c.relforcerowsecurity)
  FROM pg_catalog.pg_constraint k
  WHERE k.contype = 'f' AND k.convalidated AND k.conrelid IN (SELECT oid FROM ${SCHEMA}.tables)
    AND k.oid NOT IN (SELECT oid FROM ${SCHEMA}.keys);
END $$;
CREATE EVENT TRIGGER ${SCHEMA} ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
  EXECUTE FUNCTION ${SCHEMA}.altered();

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT name, armed FROM ${SCHEMA}.tables LOOP
    EXECUTE pg_catalog.format(
      'CREATE TRIGGER ${SCHEMA} BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s '
      'FOR EACH STATEMENT EXECUTE FUNCTION ${SCHEMA}.wrote()', t.name);
    IF t.armed THEN
      EXECUTE pg_catalog.format(
        'CREATE POLICY ${SCHEMA} ON %s TO app_owner USING (${SCHEMA}.read(%L)) '
        'WITH CHECK (${SCHEMA}.read(%L))', t.name, t.name, t.name);
    END IF;
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA ${SCHEMA} TO app_owner;
GRANT SELECT ON ${SCHEMA}.tables, ${SCHEMA}.columns TO app_owner;`;

const WRONG = `
SELECT t.name || ' is left without FORCE row-level security' AS problem
FROM ${SCHEMA}.tables t JOIN pg_catalog.pg_class c USING (oid)
WHERE t.forced AND NOT c.relforcerowsecurity
UNION ALL
SELECT DISTINCT t.name || ': a key was let through as checking nothing, but the file also ' || d.what
FROM ${SCHEMA}.keys k JOIN ${SCHEMA}.tables t ON t.oid = k.conrelid
JOIN (
  SELECT oid, what FROM ${SCHEMA}.done
  UNION ALL
  SELECT t.oid, 'rewrites it' FROM ${SCHEMA}.tables t JOIN pg_catalog.pg_class c USING (oid)
  WHERE c.relfilenode <> t.relfilenode
) d ON coalesce(pg_catalog.pg_partition_root(d.oid), d.oid)
     = coalesce(pg_catalog.pg_partition_root(k.conrelid), k.conrelid)
WHERE k.excused
ORDER BY 1`;

/**
 * Sets the watch, runs `apply`, takes it away again. Returns what `apply` left wrong. As the
 * superuser: an event trigger needs one, and the watch is not the migration's to change.
 */
export async function withUnseenRows(
  database: ScratchDb,
  apply: () => Promise<void>,
): Promise<string[]> {
  const client = await database.connect('superuser');
  try {
    await client.query(SETUP);
    await apply();
    const { rows } = await client.query<{ problem: string }>(WRONG);
    return rows.map((row) => row.problem);
  } finally {
    // A failed apply leaves them too, and the scratch database is dropped either way.
    await client.query(`DROP EVENT TRIGGER IF EXISTS ${SCHEMA};
                        DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.end();
  }
}
