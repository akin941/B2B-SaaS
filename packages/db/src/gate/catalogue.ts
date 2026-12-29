/**
 * The permission catalogue as the database holds it, for the start of a process: two global tables
 * of packages/platform and packages/authz, read whole in one statement, whatever their size. What
 * the rows mean is packages/authz's to say.
 */
export const CATALOGUE = `SELECT
  (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'key', key, 'kind', kind, 'removed', removed_at IS NOT NULL)),
                   '[]'::pg_catalog.jsonb) FROM app.module) AS modules,
  (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'key', key, 'module', module_key, 'resource', resource, 'action', action,
                     'effect', effect, 'scopes', scopes, 'description', description,
                     'removed', removed_at IS NOT NULL)),
                   '[]'::pg_catalog.jsonb) FROM app.permission) AS permissions`;
