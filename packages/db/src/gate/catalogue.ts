/**
 * The permission catalogue as the database holds it, for the start of a process: two global tables
 * of packages/platform and packages/authz, read whole in one statement, whatever their size.
 */
export interface StoredCatalogue {
  readonly modules: readonly { readonly key: string; readonly kind: string }[];
  readonly permissions: readonly {
    readonly key: string;
    readonly effect: string;
    readonly removed: boolean;
  }[];
}

export const CATALOGUE = `SELECT
  (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('key', key, 'kind', kind)),
                   '[]'::pg_catalog.jsonb) FROM app.module) AS modules,
  (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'key', key, 'effect', effect, 'removed', removed_at IS NOT NULL)),
                   '[]'::pg_catalog.jsonb) FROM app.permission) AS permissions`;

/** A database from before the catalogue holds none of it. */
export const EMPTY_CATALOGUE: StoredCatalogue = { modules: [], permissions: [] };
