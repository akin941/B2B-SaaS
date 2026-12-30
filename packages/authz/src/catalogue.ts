/**
 * Which permissions exist, and which data scopes each entity supports. A package or module declares
 * its own with `definePermissions`; `catalogueOf` joins them. The database holds the same list
 * (`syncCatalogue`), so that a role can only be given what exists. Nothing here decides an access.
 */
import { isPermissionKey, type PermissionKey } from './permission.ts';

/** How far a grant reaches. An entity names those that mean something for its records. */
export const SCOPES = ['own', 'team', 'department', 'organization'] as const;
export type Scope = (typeof SCOPES)[number];

/** Whether a holder can change anything with it. */
export type Effect = 'read' | 'write';
const EFFECTS: readonly string[] = ['read', 'write'];

/**
 * Modules that need no entitlement and cannot be switched off. Closed, and the database holds the
 * same list (packages/platform/migrations): making a module core is a decision and a migration.
 */
export const CORE_MODULES: readonly string[] = [
  'platform',
  'organization',
  'identity',
  'audit',
  'authz',
];
export type ModuleKind = 'core' | 'optional';

export interface ActionDeclaration {
  readonly action: string;
  readonly effect: Effect;
  /** One line of English. */
  readonly description: string;
}

export interface EntityDeclaration {
  /** The `resource` of `module.resource.action`. */
  readonly resource: string;
  /** The table that holds its records, `schema.table`. */
  readonly table: string;
  readonly scopes: readonly Scope[];
  readonly actions: readonly ActionDeclaration[];
}

export interface Permission {
  readonly key: PermissionKey;
  readonly module: string;
  readonly resource: string;
  readonly action: string;
  /** Of its entity: where the records it is about are held. */
  readonly table: string;
  readonly effect: Effect;
  /** In the order of `SCOPES`. */
  readonly scopes: readonly Scope[];
  readonly description: string;
}

export interface ModuleDeclaration {
  readonly module: string;
  readonly kind: ModuleKind;
  readonly tables: readonly string[];
  readonly permissions: readonly Permission[];
}

export interface Catalogue {
  readonly modules: readonly { readonly key: string; readonly kind: ModuleKind }[];
  readonly permissions: readonly Permission[];
  /** The tables that a declared entity names. */
  readonly tables: readonly string[];
  find(key: string): Permission | undefined;
}

/** A declaration, a use of a permission or a database that does not fit the catalogue. */
export class CatalogueError extends Error {
  override readonly name = 'CatalogueError';
}

const NAME = /^[a-z][a-z0-9_]*$/;
const MAX_MODULE_CHARS = 63;
const TABLE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;
/** Printable ASCII, so one line, and no language that needs a locale. */
const DESCRIPTION = /^[\x20-\x7e]{1,200}$/;

const declared = new WeakSet<object>();

const twice = (values: readonly string[]): string | undefined =>
  values.find((value, index) => values.indexOf(value) !== index);

/**
 * @throws CatalogueError naming the module and what is wrong with it: a declaration that cannot be
 * made stops the start-up.
 */
export function definePermissions(given: {
  readonly module: string;
  /** Empty for a module that has no permission yet. */
  readonly entities: readonly EntityDeclaration[];
}): ModuleDeclaration {
  const { module, entities } = given;
  const fail = (what: string): never => {
    throw new CatalogueError(`Permissions of ${module}: ${what}`);
  };
  if (!NAME.test(module) || module.length > MAX_MODULE_CHARS) fail('malformed module key');
  const resource = twice(entities.map((entity) => entity.resource));
  if (resource !== undefined) fail(`the entity ${resource} is declared twice`);
  const table = twice(entities.map((entity) => entity.table));
  if (table !== undefined) fail(`two entities name the table ${table}`);

  const permissions = entities.flatMap((entity) => {
    const where = `entity ${entity.resource}`;
    if (!NAME.test(entity.resource)) fail(`${where}: malformed resource name`);
    if (!TABLE.test(entity.table)) fail(`${where}: the table is named schema.table`);
    if (entity.scopes.length === 0) fail(`${where}: no scope`);
    const unknown = entity.scopes.find((scope) => !SCOPES.includes(scope));
    if (unknown !== undefined) fail(`${where}: unknown scope ${unknown}`);
    if (twice(entity.scopes) !== undefined) fail(`${where}: a scope is named twice`);
    if (entity.actions.length === 0) fail(`${where}: no action`);
    const action = twice(entity.actions.map((each) => each.action));
    if (action !== undefined) fail(`${where}: the action ${action} is declared twice`);
    const scopes = Object.freeze(SCOPES.filter((scope) => entity.scopes.includes(scope)));
    return entity.actions.map(({ action: name, effect, description }): Permission => {
      const key = `${module}.${entity.resource}.${name}`;
      if (!NAME.test(name) || !isPermissionKey(key)) fail(`malformed or too long key ${key}`);
      if (!EFFECTS.includes(effect)) fail(`${key}: the effect is read or write`);
      if (!DESCRIPTION.test(description) || description.trim() === '') {
        fail(`${key}: a description is one line of at most 200 ASCII characters`);
      }
      return Object.freeze({
        key: key as PermissionKey,
        ...{ module, resource: entity.resource, action: name, table: entity.table },
        ...{ effect, scopes, description },
      });
    });
  });

  const declaration: ModuleDeclaration = Object.freeze({
    module,
    kind: CORE_MODULES.includes(module) ? 'core' : 'optional',
    tables: Object.freeze(entities.map((entity) => entity.table)),
    permissions: Object.freeze(permissions),
  });
  declared.add(declaration);
  return declaration;
}

/** @throws CatalogueError where two declarations name one module or one table */
export function catalogueOf(declarations: readonly ModuleDeclaration[]): Catalogue {
  if (declarations.some((each) => !declared.has(each))) {
    throw new CatalogueError('A declaration was not made by definePermissions');
  }
  const module = twice(declarations.map((each) => each.module));
  if (module !== undefined) throw new CatalogueError(`Two packages declare the module ${module}`);
  const tables = declarations.flatMap((each) => each.tables);
  const table = twice(tables);
  if (table !== undefined) throw new CatalogueError(`Two modules declare the table ${table}`);
  const permissions = declarations.flatMap((each) => each.permissions);
  const byKey = new Map<string, Permission>(permissions.map((each) => [each.key, each]));
  return Object.freeze({
    modules: Object.freeze(
      declarations.map(({ module: key, kind }) => Object.freeze({ key, kind })),
    ),
    permissions: Object.freeze(permissions),
    tables: Object.freeze(tables),
    find: (key: string) => byKey.get(key),
  });
}
