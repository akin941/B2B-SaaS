/**
 * The catalog leak gate: judges the END STATE of a migrated database, read from `pg_catalog`,
 * never from migration files. Every table must be provably tenant-isolated or on the allowlist,
 * and nothing may let an application role get around that. What it does not understand is a
 * violation.
 */
import { assertRuntimeRole, RuntimeRoleError } from '@aibos/db/bootstrap';
import {
  EXEMPTIBLE_RULES,
  personCondition,
  type AllowlistEntry,
  type AllowlistItem,
  type LibrarySchemaEntry,
  type LibraryTable,
  type ReplacementPolicy,
  type RolePrivileges,
  type RuleId,
} from './allowlist.ts';
import {
  APPLICATION_ROLES,
  BUILT_IN_EXTENSION,
  KNOWN_ROLES,
  OWNER,
  snapshot,
  type ApplicationRole,
  type Catalog,
  type CatalogClient,
  type Held,
  type Policy,
  type Relation,
} from './queries.ts';

export { APPLICATION_ROLES, type ApplicationRole, type CatalogClient } from './queries.ts';

export interface TableRef {
  schema: string;
  name: string;
  /** Says whose the row is: `tenant_id`, or what the allowlist entry of a tenant root names. */
  tenantColumn: string;
  /** What the allowlist lets app_auth do with it: nothing, for most. */
  auth: readonly string[];
}

/** A table that belongs to no tenant, and what the allowlist lets each application role do. */
export interface GlobalTableRef {
  schema: string;
  name: string;
  privileges: RolePrivileges;
  /** Read whole by every tenant, and written by no application role. */
  lookup: boolean;
}

/** A table that belongs to a person (`person` of its allowlist entry). */
export interface PersonTableRef {
  schema: string;
  name: string;
  /** Says whose the row is. */
  personColumn: string;
}

export interface Violation {
  rule: RuleId;
  object: string;
  detail: string;
}

export interface AuditOptions {
  /** One connection logged in as each application role, to the database being audited. */
  roleClients: Record<ApplicationRole, CatalogClient>;
  /** Fewer tenant tables than this means the discovery is broken. */
  minTenantTables: number;
}

const RUNTIME: ApplicationRole = 'app_runtime';
const APP_SCHEMA = 'app';
/** PostgreSQL's own schema: must stay empty; its default `USAGE` for PUBLIC is accepted. */
const BUILT_IN_SCHEMA = 'public';
/** Never the subject of a library entry: their rules may not be swapped for privilege lists. */
const NOT_LIBRARY_SCHEMAS = [APP_SCHEMA, BUILT_IN_SCHEMA, 'information_schema', 'migrations'];
const LANGUAGES = ['internal', 'c', 'sql', 'plpgsql'];
/** Trusted or not, never on any allowlist. */
const FORBIDDEN_EXTENSION = /^(.*_)?(plperl|pltcl|plpython)/;

/** What `pg_default_acl` must hold, no more and no less: `role schema type grantee privilege`. */
const DEFAULT_PRIVILEGES = [
  // Globally, functions: only the owner, so PUBLIC gets no EXECUTE.
  'app_owner * f app_owner EXECUTE',
  ...['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((p) => `app_owner app r app_runtime ${p}`),
  'app_owner app S app_runtime USAGE',
];

/** An entry exempting one of these says nothing about access unless it lists the privileges. */
const NEEDS_PRIVILEGES = [
  'definer-function',
  'executable-function',
  'tenant-column',
  'policy-exact',
  'rls-enabled',
  'view-invoker',
  'auth-grants',
];
/** Nor does it say what was reviewed, unless it pins the definition. */
const NEEDS_DEFINITION = ['definer-function', 'executable-function'];
const PRIVILEGE = /^(?:(SELECT|INSERT|UPDATE)\s*(?:\(([^()]+)\))?|(DELETE|USAGE|CREATE|EXECUTE))$/;
const TABLE_PRIVILEGE = /^(SELECT|INSERT|UPDATE|DELETE)$/;

/** A finding before the allowlist. `final` ones cannot be exempted. */
interface Finding extends Violation {
  final?: boolean;
}

/** `assertRuntimeRole` on a connection that really is that role, in that database. */
async function checkRole(
  role: ApplicationRole,
  client: CatalogClient,
  database: string,
  /** What the allowlist lets it execute: each of them, and nothing else. */
  functions: readonly string[],
  /** The policies the allowlist lets be open to it, as `assertRuntimeRole` names them. */
  openPolicies: readonly string[],
): Promise<Finding[]> {
  const found = (detail: string): Finding[] => [{ rule: 'runtime-role', object: role, detail }];
  const { rows } = await client.query(
    `SELECT current_user::text AS role, pg_catalog.current_database()::text AS database`,
    [],
  );
  const [row] = rows as { role: string; database: string }[];
  if (row?.role !== role || row.database !== database) {
    return found(`the connection given for ${role} is not that role in the audited database`);
  }
  try {
    await assertRuntimeRole(
      { query: (text, values) => client.query(text, values) },
      [],
      functions,
      openPolicies,
    );
  } catch (error) {
    if (!(error instanceof RuntimeRoleError)) throw error;
    return found(error.message);
  }
  return [];
}

/** `SELECT(b, a)` and `SELECT(a,b)` are one privilege. */
function normalized(privilege: string): string {
  const [, name, columns, whole] = PRIVILEGE.exec(privilege) ?? [];
  if (columns === undefined) return name ?? whole ?? privilege;
  const list = columns.split(',').map((column) => column.trim());
  return `${String(name)}(${list.sort().join(',')})`;
}

const listed = (privileges: readonly string[]): string =>
  `[${privileges.map(normalized).sort().join(', ')}]`;

/** Why the privileges of an entry are not usable, or nothing. */
function invalidPrivileges(privileges: RolePrivileges, pattern: RegExp): string | undefined {
  for (const role of APPLICATION_ROLES) {
    // Entries are data: a missing role must not read as "nothing held".
    const list: unknown = privileges[role];
    if (!Array.isArray(list)) return `privileges of ${role} are not listed`;
    const bad = (list as string[]).find((p) => !pattern.test(p));
    if (bad !== undefined) return `"${bad}" is not a privilege this entry can list`;
  }
  return undefined;
}

/** Whether a library entry names its tables one by one. */
const isClosed = (tables: LibrarySchemaEntry['tables']): tables is readonly LibraryTable[] =>
  Array.isArray(tables);

const isLibrary = (item: AllowlistItem): item is LibrarySchemaEntry => 'kind' in item;

/** Why the entry is not acceptable, or nothing. */
function invalidEntry(entry: AllowlistEntry): string | undefined {
  if (entry.reason.trim() === '') return 'entry without a reason';
  if (entry.object.trim() === '' || /[*%]/.test(entry.object)) return 'not one named object';
  if (entry.exempts.length === 0) return 'entry exempts no rule';
  const rule = entry.exempts.find((r) => !(EXEMPTIBLE_RULES as readonly string[]).includes(r));
  if (rule !== undefined) return `rule ${rule} cannot be exempted`;
  const exempts = (name: (typeof EXEMPTIBLE_RULES)[number]) => entry.exempts.includes(name);
  if (entry.replacement) {
    if (!exempts('policy-exact')) return 'a replacement policy needs policy-exact in exempts';
    if (entry.replacement.length === 0) return 'an empty replacement list';
  } else if (exempts('policy-exact') && !exempts('rls-enabled')) {
    return 'policy-exact without a replacement is only for a table that exempts rls-enabled';
  }
  const open = entry.exempts.find((r) => NEEDS_PRIVILEGES.includes(r));
  if (open !== undefined && !entry.privileges) return `${open} needs the exact privileges`;
  const pinned = entry.exempts.find((r) => NEEDS_DEFINITION.includes(r));
  if ((pinned !== undefined) !== (entry.sha256 !== undefined)) {
    return 'sha256 belongs to an entry for a function, which needs it';
  }
  if (entry.isolation !== undefined) {
    if (!exempts('tenant-column')) return 'an isolation column needs tenant-column in exempts';
    if (!entry.replacement) return 'an isolation column needs the exact policies';
    if (entry.isolation === 'tenant_id') return 'tenant_id needs no entry';
  }
  if (exempts('tenant-column') && entry.isolation === undefined) {
    const held = Object.values(entry.privileges ?? {}).flat() as string[];
    // Granted on the whole table it would cover every column that is added later.
    const whole = held.find((privilege) => /^(SELECT|INSERT|UPDATE)$/.test(privilege));
    if (whole !== undefined) return `${whole} on a global table must list its columns`;
  }
  if (entry.person !== undefined) {
    if (exempts('tenant-column')) return "a person's table has a tenant_id: one without is global";
    if (!entry.replacement?.every(({ roles }) => roles.join() === 'app_auth')) {
      return "a person's table needs the exact policies, for app_auth alone";
    }
    const { person } = entry;
    const conditions = entry.replacement.flatMap(({ using, check }) =>
      [using, check].filter((text) => text !== null),
    );
    // Any other column would be tried by the behaviour gate, and protect nothing.
    if (!conditions.every((text) => text === personCondition(person))) {
      return "the policies of a person's table compare its person column, and nothing else";
    }
    for (const role of ['app_runtime', 'app_queue'] as const) {
      if (entry.privileges?.[role].length !== 0) return `${role} has nothing on a person's table`;
    }
  }
  if (entry.lookup !== undefined) {
    if (!exempts('tenant-column') || entry.isolation !== undefined) {
      return 'a lookup table is a global one';
    }
    const { app_runtime = [], app_auth = [], app_queue = [] } = entry.privileges ?? {};
    const onlyReads = app_runtime.length === 1 && app_runtime[0]?.startsWith('SELECT(') === true;
    if (!onlyReads || app_auth.length > 0 || app_queue.length > 0) {
      return 'of a lookup table app_runtime reads named columns, and no role does anything else';
    }
  }
  if (exempts('table-trigger') !== (entry.trigger !== undefined)) {
    return 'a trigger pin belongs to an entry for a trigger, which needs it';
  }
  if (exempts('extension') && FORBIDDEN_EXTENSION.test(entry.object)) {
    return 'this extension may never be allowed';
  }
  return entry.privileges && invalidPrivileges(entry.privileges, PRIVILEGE);
}

function invalidLibrary({ schema, reason, tables, sequences }: LibrarySchemaEntry) {
  if (reason.trim() === '') return 'entry without a reason';
  if (schema.trim() === '' || /[*%]/.test(schema)) return 'not one named schema';
  if (schema.startsWith('pg_') || NOT_LIBRARY_SCHEMAS.includes(schema)) {
    return 'this schema cannot belong to a library';
  }
  const wrong = invalidPrivileges(sequences, /^USAGE$/);
  if (!isClosed(tables)) return wrong ?? invalidPrivileges(tables, TABLE_PRIVILEGE);
  if (tables.length === 0) return 'an empty list of tables';
  if (new Set(tables.map(({ name }) => name)).size < tables.length) return 'a table listed twice';
  return tables.reduce(
    (found, { privileges }) => found ?? invalidPrivileges(privileges, PRIVILEGE),
    wrong,
  );
}

interface Allowlisted {
  findings: Finding[];
  /** `rule object` to the valid entry that exempts it. */
  exemptions: Map<string, AllowlistEntry>;
  entries: Map<string, AllowlistEntry>;
  libraries: Map<string, LibrarySchemaEntry>;
}

/** Sorts out the entries; one that is not acceptable is a finding and frees nothing. */
function read(allowlist: readonly AllowlistItem[]): Allowlisted {
  const result: Allowlisted = {
    findings: [],
    exemptions: new Map(),
    entries: new Map(),
    libraries: new Map(),
  };
  for (const item of allowlist) {
    const object = isLibrary(item) ? item.schema : item.object;
    const problem =
      (isLibrary(item) ? invalidLibrary(item) : invalidEntry(item)) ??
      (result.entries.has(object) || result.libraries.has(object) ? 'listed twice' : undefined);
    if (problem !== undefined) {
      result.findings.push({ rule: 'stale-allowlist', object, detail: problem });
    } else if (isLibrary(item)) {
      result.libraries.set(object, item);
    } else {
      result.entries.set(object, item);
      for (const rule of item.exempts) result.exemptions.set(`${rule} ${object}`, item);
    }
  }
  return result;
}

const describePolicy = (p: Policy | ReplacementPolicy): string =>
  JSON.stringify([
    p.name,
    [...p.roles].sort(),
    p.command,
    p.permissive ? 'permissive' : 'restrictive',
    p.using,
    p.check,
  ]);

/** Why the table's policies are not exactly the tenant policy. */
function tenantPolicyProblems(policies: Policy[], catalog: Catalog): string[] {
  const [policy] = policies;
  if (!policy) return ['no policy'];
  // Another permissive policy is OR-ed in, whatever role it names; a restrictive one runs its
  // own expression over rows of every tenant.
  if (policies.length > 1) {
    return [
      `expected one policy, found ${String(policies.length)}: ${policies.map((p) => p.name).join(', ')}`,
    ];
  }
  const problems: string[] = [];
  if (!policy.permissive) problems.push('not permissive');
  if (policy.command !== 'ALL') problems.push(`for ${policy.command}, not ALL`);
  if (policy.roles.join() !== RUNTIME) {
    problems.push(`to ${policy.roles.join(', ')}, not to ${RUNTIME} alone`);
  }
  const { canonical } = catalog;
  if (policy.using !== canonical) problems.push(`USING is ${policy.using ?? 'missing'}`);
  if (policy.check !== canonical) problems.push(`WITH CHECK is ${policy.check ?? 'missing'}`);
  // The same text can run another operator: the tenant policy uses nothing of the application.
  for (const code of catalog.policyCode.filter((c) => c.policy === policy.id)) {
    problems.push(`depends on ${code.object}`);
  }
  return problems;
}

/** Why the table's policies are not the set the entry names. */
function replacementProblems(
  policies: Policy[],
  replacement: readonly ReplacementPolicy[],
  catalog: Catalog,
): string[] {
  const actual = policies.map(describePolicy).sort();
  if (actual.join('\n') !== replacement.map(describePolicy).sort().join('\n')) {
    return [`not the listed policies: ${actual.join(' ') || 'no policy'}`];
  }
  return policies.flatMap((policy) => {
    const code = catalog.policyCode.filter((c) => c.policy === policy.id);
    const pins = replacement.find((r) => r.name === policy.name)?.code ?? [];
    const actualCode = code.map((c) => `${c.object} sha256=${c.sha256 ?? 'cannot be pinned'}`);
    const pinned = pins.map((p) => `${p.object} sha256=${p.sha256}`);
    if (
      code.every((c) => c.sha256 !== null) &&
      actualCode.sort().join('\n') === pinned.sort().join('\n')
    ) {
      return [];
    }
    return [`policy ${policy.name} depends on [${actualCode.join('; ')}], not as pinned`];
  });
}

/** A search_path that no caller and no other schema's owner can steer. */
function fixedSearchPath(config: string[]): boolean {
  const setting = config.find((c) => c.startsWith('search_path='));
  if (setting === undefined) return false;
  const value = setting.slice('search_path='.length);
  if (value === '""') return true;
  const path = value.split(',').map((part) => part.trim().replace(/^"(.*)"$/, '$1'));
  return (
    path.every((part) => ['pg_catalog', APP_SCHEMA, 'pg_temp'].includes(part)) &&
    // Unlisted, pg_temp is searched first.
    path.at(-1) === 'pg_temp'
  );
}

/** What each application role holds, by object, in the form an entry lists it. */
function heldBy(rows: Held[]): (object: string, role: ApplicationRole) => string[] {
  const held = new Map<string, string[]>();
  for (const { object, role, privilege, columns } of rows) {
    const key = `${role} ${object}`;
    const name = columns === null ? privilege : `${privilege}(${[...columns].sort().join(',')})`;
    held.set(key, [...(held.get(key) ?? []), name]);
  }
  return (object, role) => held.get(`${role} ${object}`) ?? [];
}

type Add = (rule: RuleId, object: string, detail: string, final?: boolean) => void;

/** The roles themselves: cluster-wide, so no schema and no allowlist is involved. */
function judgeRoles(catalog: Catalog, add: Add): void {
  for (const role of KNOWN_ROLES) {
    const found = catalog.roles.find((r) => r.role === role);
    if (!found) add('runtime-role', role, 'role not found', true);
    else if (found.attributes.length > 0) {
      add('runtime-role', role, `has ${found.attributes.join(', ')}`, true);
    }
  }
  for (const { member, role } of catalog.memberships) {
    // An application role can SET ROLE to it, whatever it does not inherit.
    if (member === OWNER) add('runtime-role', member, `member of ${role}`, true);
    else add('role-membership', member, `member of ${role}`, true);
  }
  for (const { role, why } of catalog.unknownRoles) {
    add('unknown-role', role, `a role outside the four with ${why.join(', ')}`, true);
  }
}

/** Grants: what is given, to whom, and what the application roles can actually do. */
function judgeGrants(catalog: Catalog, libraries: Allowlisted['libraries'], add: Add): void {
  for (const grant of catalog.grants) {
    const { object, schema, type, privilege, grantee, own, grantable } = grant;
    if (grantee === 'PUBLIC') {
      // USAGE on a type reaches no data, and PUBLIC has it by default.
      if (type || (schema === BUILT_IN_SCHEMA && privilege === 'USAGE')) continue;
      add('runtime-grants', object, `${privilege} granted to PUBLIC`, true);
    } else if (!KNOWN_ROLES.includes(grantee)) {
      if (!own) add('unknown-grantee', object, `${privilege} granted to ${grantee}`, true);
    } else if (grantable && grantee !== OWNER) {
      add('runtime-grants', object, `${grantee} may pass on ${privilege}`, true);
    }
  }
  for (const { role, privilege, object } of catalog.forbidden) {
    add('runtime-grants', object, `${role} has ${privilege}`, true);
  }
  for (const { role, name } of catalog.lostBuiltins) {
    add('needed-builtin', name, `${role} cannot execute it`, true);
  }
  // app_auth works before a tenant is chosen: it holds nothing unless an entry says so. Its
  // policies are judged with their tables: any that is not in a replacement list is a finding.
  const auth = new Map<string, string[]>();
  for (const { object, schema, role, privilege } of catalog.held) {
    // CREATE is a runtime-grants finding; a library entry lists the rest itself.
    if (role === 'app_runtime' || privilege === 'CREATE') continue;
    if (object === BUILT_IN_SCHEMA) continue;
    if (role === 'app_queue') {
      // It runs a library over the jobs of all tenants: outside of that library's schema there is
      // nothing for it, and no entry can say otherwise. Functions have a rule of their own.
      if (!libraries.has(schema)) {
        add(
          'runtime-grants',
          object,
          `app_queue has ${privilege} outside a library's schema`,
          true,
        );
      }
      continue;
    }
    if (libraries.has(schema) && privilege !== 'EXECUTE') continue;
    auth.set(object, [...(auth.get(object) ?? []), privilege]);
  }
  for (const [object, privileges] of auth) {
    add('auth-grants', object, `app_auth has ${privileges.sort().join(', ')}`);
  }
}

/** The relations of a library's schema: no tenant rules, but exact privileges. */
function judgeLibrary(
  catalog: Catalog,
  entry: LibrarySchemaEntry,
  held: ReturnType<typeof heldBy>,
  add: Add,
): void {
  const { schema } = entry;
  const found = catalog.schemas.find((s) => s.schema === schema);
  if (!found) {
    add('stale-allowlist', schema, 'no such library schema', true);
    return;
  }
  const compare = (object: string, role: ApplicationRole, expected: readonly string[]) => {
    const actual = listed(held(object, role));
    if (actual !== listed(expected)) {
      add(
        'exact-privileges',
        object,
        `${role} holds ${actual}, the entry lists ${listed(expected)}`,
        true,
      );
    }
  };
  const { tables, sequences } = entry;
  const named = isClosed(tables) ? new Map(tables.map((t) => [t.name, t])) : undefined;
  const lists = isClosed(tables) ? tables.map((t) => t.privileges) : [tables];
  for (const role of APPLICATION_ROLES) {
    const used = [...lists, sequences].some((privileges) => privileges[role].length > 0);
    compare(found.key, role, used ? ['USAGE'] : []);
  }
  for (const relation of catalog.relations.filter((r) => r.schema === schema)) {
    const { key, kind, partition, tenantType } = relation;
    // No tenant rule applies here, so no tenant data may be here. An index repeats its table's.
    if (tenantType !== null && kind !== 'i' && kind !== 'I') {
      add('library-schema', key, 'has a tenant_id column', true);
    }
    if (!['r', 'p', 'v', 'm', 'f', 'S'].includes(kind)) continue;
    let expected = isClosed(tables) ? undefined : tables;
    if (kind === 'S') expected = sequences;
    else if (named) {
      const table = named.get(relation.name);
      named.delete(relation.name);
      if (!table || (kind !== 'r' && kind !== 'p')) {
        add('library-schema', key, 'not a table the entry lists', true);
        continue;
      }
      expected = table.privileges;
      if (!relation.rls) add('rls-enabled', key, 'row-level security is not enabled', true);
      if (!relation.forced) add('rls-forced', key, 'row-level security is not forced', true);
      const policies = catalog.policies.filter((p) => p.relation === key);
      for (const problem of replacementProblems(policies, table.policies, catalog)) {
        add('policy-exact', key, problem, true);
      }
    }
    if (!expected) continue;
    for (const role of APPLICATION_ROLES) {
      // Rows of a partition are reached through its parent, so it needs no grant of its own.
      if (partition && held(key, role).length === 0) continue;
      compare(key, role, expected[role]);
    }
  }
  for (const name of named?.keys() ?? []) {
    add('library-schema', `${schema}.${name}`, 'the entry lists a table that is not there', true);
  }
  for (const { key, schema: own, source } of catalog.viewSources) {
    if (own === schema) add('library-schema', key, `view over schema ${source}`, true);
  }
  for (const { key, schema: own, owner } of catalog.types) {
    if (own === schema && owner !== OWNER) add('owner', key, `owned by ${owner}`, true);
  }
}

/** Ordinary, partitioned and partition tables outside a library's schema. */
function judgeTable(
  catalog: Catalog,
  relation: Relation,
  entry: AllowlistEntry | undefined,
  add: Add,
): void {
  const { key } = relation;
  if (relation.tenantType === null) add('tenant-column', key, 'no tenant_id column');
  else if (relation.tenantType !== 'uuid') {
    add('tenant-column', key, `tenant_id is ${relation.tenantType}, not uuid`);
  } else if (!relation.tenantNotNull) add('tenant-column', key, 'tenant_id is not NOT NULL');
  // Referential actions write the default without row-level security, and so may an INSERT
  // through a policy that is not the tenant's: any other value is a way into another tenant.
  const { tenantDefault, tenantDefaultCode } = relation;
  if (tenantDefault !== null && (tenantDefault !== catalog.canonicalDefault || tenantDefaultCode)) {
    const why = tenantDefaultCode ? ', with code of the application' : '';
    add('tenant-column', key, `tenant_id has the default ${tenantDefault}${why}`, true);
  }
  if (!relation.rls) add('rls-enabled', key, 'row-level security is not enabled');
  if (!relation.forced) add('rls-forced', key, 'row-level security is not forced');

  const { isolation, person } = entry ?? {};
  if (person !== undefined && !relation.uuidColumns.includes(person)) {
    add('tenant-column', key, `the person column ${person} is no uuid that is NOT NULL`, true);
  }
  const primary = catalog.indexes.find((i) => i.relation === key && i.primary);
  if (isolation !== undefined && primary?.columns.join() !== `${isolation} uuid`) {
    const detail = `the primary key is not the isolation column ${isolation} alone, as uuid`;
    add('tenant-column', key, detail, true);
  }

  const policies = catalog.policies.filter((p) => p.relation === key);
  if (entry?.replacement) {
    // The finding the entry answers; what it lists is judged here and cannot be exempted.
    add('policy-exact', key, 'replaced by the allowlist');
    for (const problem of replacementProblems(policies, entry.replacement, catalog)) {
      add('policy-exact', key, problem, true);
    }
  } else {
    const problems = tenantPolicyProblems(policies, catalog);
    if (problems.length > 0) add('policy-exact', key, problems.join('; '));
  }

  const indexes = catalog.indexes.filter((i) => i.relation === key);
  if (!indexes.some((i) => i.tenantFirst && i.usable)) {
    add('tenant-index', key, 'no valid, non-partial index starts with tenant_id');
  }
  if (!indexes.some((i) => i.primary && i.tenantFirst)) {
    add('tenant-primary-key', key, 'no primary key that starts with tenant_id');
  }
}

interface Judged {
  findings: Finding[];
  tenantTables: TableRef[];
  globalTables: GlobalTableRef[];
  personTables: PersonTableRef[];
}

/** Every rule over the catalog. */
function judge(catalog: Catalog, { exemptions, entries, libraries }: Allowlisted): Judged {
  const findings: Finding[] = [];
  const add: Add = (rule, object, detail, final = false) => {
    findings.push({ rule, object, detail, final });
  };
  const exempt = (rule: RuleId, object: string) => exemptions.has(`${rule} ${object}`);
  const held = heldBy(catalog.held);
  const inLibrary = (schema: string) => libraries.has(schema);

  if (!catalog.schemas.some((s) => s.schema === APP_SCHEMA)) {
    add('empty-catalog', APP_SCHEMA, 'the application schema was not found', true);
  }
  judgeRoles(catalog, add);

  for (const { schema, key, owner } of catalog.schemas) {
    if (schema === BUILT_IN_SCHEMA) continue;
    if (schema !== APP_SCHEMA && !inLibrary(schema)) {
      add('unknown-schema', key, 'neither app nor allowlisted');
    }
    if (owner !== OWNER) add('owner', key, `schema owned by ${owner}`, inLibrary(schema));
  }
  for (const { schema, key } of [...catalog.relations, ...catalog.functions, ...catalog.types]) {
    if (schema === BUILT_IN_SCHEMA) add('unknown-schema', key, 'public must stay empty');
  }

  const tenantTables: TableRef[] = [];
  const globalTables: GlobalTableRef[] = [];
  const personTables: PersonTableRef[] = [];
  /** The tenant tables again, as the catalog spells them. */
  const ofTenants = new Set<string>();
  for (const relation of catalog.relations) {
    const { key, schema, kind, owner } = relation;
    // Indexes are judged with their table; composite and TOAST types hold no rows of their own.
    if (['i', 'I', 'c', 't'].includes(kind)) continue;
    if (!['r', 'p', 'v', 'm', 'f', 'S'].includes(kind)) {
      add('unknown-relation', key, `relation kind "${kind}" is not understood`, true);
      continue;
    }
    if (owner !== OWNER) add('owner', key, `owned by ${owner}`, inLibrary(schema));
    if (kind === 'f') add('view-invoker', key, 'foreign table: row-level security cannot apply');
    if (inLibrary(schema)) continue;
    if (kind === 'v' && !relation.invoker) {
      add('view-invoker', key, 'view without security_invoker = true');
    }
    if (kind === 'm')
      add('view-invoker', key, 'materialized view: row-level security cannot apply');
    if (kind !== 'r' && kind !== 'p') continue;
    const entry = entries.get(key);
    const { name } = relation;
    const tenantColumn = exempt('tenant-column', key) ? entry?.isolation : 'tenant_id';
    if (tenantColumn !== undefined) {
      ofTenants.add(key);
      if (entry?.person !== undefined) {
        personTables.push({ schema, name, personColumn: entry.person });
      } else {
        tenantTables.push({ schema, name, tenantColumn, auth: entry?.privileges?.app_auth ?? [] });
      }
    } else if (entry?.privileges) {
      globalTables.push({
        ...{ schema, name, privileges: entry.privileges },
        lookup: entry.lookup === true,
      });
    }
    judgeTable(catalog, relation, entry, add);
  }
  for (const library of libraries.values()) judgeLibrary(catalog, library, held, add);

  for (const { object, privileges } of entries.values()) {
    if (!privileges) continue;
    for (const role of APPLICATION_ROLES) {
      const actual = listed(held(object, role));
      if (actual !== listed(privileges[role])) {
        const expected = listed(privileges[role]);
        add(
          'exact-privileges',
          object,
          `${role} holds ${actual}, the entry lists ${expected}`,
          true,
        );
      }
    }
  }

  for (const { key, acrossSchemas } of catalog.inherited) {
    const detail = acrossSchemas
      ? 'its parent is in another schema'
      : 'table inheritance is not understood';
    add('unknown-relation', key, detail, true);
  }
  const librarySchemaOf = new Map(catalog.relations.map((r) => [r.key, inLibrary(r.schema)]));
  for (const index of catalog.indexes) {
    if (index.unique && !index.tenantInKey && !librarySchemaOf.get(index.relation)) {
      add('tenant-unique', index.key, `unique index ${index.name} without tenant_id`);
    }
  }

  // A table is global only when an entry says so.
  for (const key of catalog.foreignKeys) {
    // Whatever it refers to: the action runs without row-level security.
    if (key.setsTenant) {
      add(
        'fk-action',
        key.key,
        'ON DELETE or ON UPDATE sets tenant_id to its default or NULL',
        true,
      );
    }
    // It runs without row-level security too: it removes or rewrites rows whatever a role may do.
    // Of every reference of a tenant table, also one to a global table.
    else if (key.actions.length > 0 && ofTenants.has(key.source)) {
      add('fk-cascade', key.key, `${key.actions.join(' ')}: only NO ACTION and RESTRICT`);
    }
    if (inLibrary(key.schema) || inLibrary(key.targetSchema)) {
      // A library's schema and the rest of the database never reference each other.
      if (key.schema !== key.targetSchema) {
        add('library-schema', key.key, `foreign key to ${key.target}, in another schema`, true);
      }
      continue;
    }
    const isolation = exempt('tenant-column', key.target)
      ? entries.get(key.target)?.isolation
      : 'tenant_id';
    if (isolation === undefined) continue;
    if (key.tenantTarget !== isolation) {
      add('composite-fk', key.key, `does not pair tenant_id with ${isolation} of ${key.target}`);
    } else if (!key.enforced) add('composite-fk', key.key, 'NOT ENFORCED');
    // Rows that were there before may still point into another tenant.
    else if (!key.validated) add('composite-fk', key.key, 'NOT VALID');
  }

  for (const { key, schema, owner, definer, config, sha256 } of catalog.functions) {
    if (owner !== OWNER) add('owner', key, `owned by ${owner}`, inLibrary(schema));
    const pin = entries.get(key)?.sha256;
    if (pin !== undefined && pin !== sha256) {
      add('exact-definition', key, `sha256=${sha256 ?? 'cannot be pinned'}, not as pinned`, true);
    }
    // Whoever calls it runs its code: one that executes SQL text from an argument is enough to
    // get around what the role may not do itself. SECURITY DEFINER or not.
    const callers = APPLICATION_ROLES.filter((role) => held(key, role).length > 0);
    if (callers.length > 0) {
      add('executable-function', key, `${callers.join(' and ')} may execute it`);
    }
    if (!definer) continue;
    add('definer-function', key, 'SECURITY DEFINER', inLibrary(schema));
    if (exempt('definer-function', key) && !fixedSearchPath(config)) {
      add('definer-function', key, 'SECURITY DEFINER without a fixed, safe search_path', true);
    }
  }

  for (const { key, definition, enabled, sha256 } of catalog.triggers) {
    add('table-trigger', key, `trigger: code run by writes: ${definition}; sha256=${sha256}`);
    const pin = entries.get(key)?.trigger;
    if (!pin) continue;
    if (definition !== pin.definition) {
      add('table-trigger', key, `not as pinned: ${definition}`, true);
    }
    if (enabled !== 'O') add('table-trigger', key, `not enabled as pinned: ${enabled}`, true);
    if (sha256 !== pin.sha256) {
      add('exact-definition', key, `function sha256=${sha256}, not as pinned`, true);
    }
  }
  for (const { key } of catalog.rules) add('table-rule', key, 'rule: rewrites statements');

  judgeGrants(catalog, libraries, add);

  const defaults = new Set(catalog.defaults.map((d) => d.entry));
  for (const entry of defaults) {
    if (!DEFAULT_PRIVILEGES.includes(entry)) {
      add('default-privileges', OWNER, `unexpected default privilege: ${entry}`, true);
    }
  }
  for (const entry of DEFAULT_PRIVILEGES) {
    if (!defaults.has(entry)) {
      // Without the global function entry the built-in default applies again: PUBLIC.
      add('default-privileges', OWNER, `missing default privilege: ${entry}`, true);
    }
  }

  for (const { name } of catalog.extensions) {
    if (name === BUILT_IN_EXTENSION) continue;
    const forbidden = FORBIDDEN_EXTENSION.test(name);
    add('extension', name, forbidden ? 'forbidden extension' : 'not allowlisted', forbidden);
  }
  for (const { key, extension, role } of catalog.extensionFunctions) {
    add(
      'extension-function',
      key,
      `${role} may execute this function of ${extension}; no extension with functions is ` +
        'supported yet (leak-gate/README.md, "Extension")',
    );
  }
  for (const { name } of catalog.languages) {
    if (!LANGUAGES.includes(name)) add('language', name, 'language is not allowed', true);
  }

  const elsewhere: [RuleId, { name: string }[], string][] = [
    ['event-trigger', catalog.eventTriggers, 'event trigger: code run by schema changes'],
    ['foreign-data-wrapper', catalog.foreignDataWrappers, 'foreign data wrapper'],
    ['foreign-server', catalog.foreignServers, 'foreign server: data outside this database'],
    ['publication', catalog.publications, 'publication: rows leave without row-level security'],
    ['subscription', catalog.subscriptions, 'subscription: rows arrive without row-level security'],
  ];
  for (const [rule, found, detail] of elsewhere) {
    for (const { name } of found) add(rule, name, detail);
  }

  return { findings, tenantTables, globalTables, personTables };
}

export async function auditCatalog(
  client: CatalogClient,
  allowlist: readonly AllowlistItem[],
  { roleClients, minTenantTables }: AuditOptions,
): Promise<{
  tenantTables: TableRef[];
  globalTables: GlobalTableRef[];
  personTables: PersonTableRef[];
  violations: Violation[];
}> {
  const { database, catalog } = await snapshot(client);

  const allowlisted = read(allowlist);
  const findings = [...allowlisted.findings];
  const used = new Set<string>();
  const judged = judge(catalog, allowlisted);
  for (const finding of judged.findings) {
    const key = `${finding.rule} ${finding.object}`;
    if (!finding.final && allowlisted.exemptions.has(key)) used.add(key);
    else findings.push(finding);
  }
  for (const [key, entry] of allowlisted.exemptions) {
    if (!used.has(key)) {
      const rule = key.slice(0, key.indexOf(' '));
      findings.push({
        rule: 'stale-allowlist',
        object: entry.object,
        detail: `nothing to exempt from ${rule}`,
      });
    }
  }

  for (const role of APPLICATION_ROLES) {
    const functions = [...allowlisted.entries.values()]
      .filter(({ privileges }) => privileges?.[role].includes('EXECUTE'))
      .map(({ object }) => object);
    const openPolicies = [...allowlisted.entries.values()].flatMap(({ object, replacement = [] }) =>
      replacement
        .filter(
          ({ roles, using, check }) => roles.includes(role) && [using, check].includes('true'),
        )
        .map(({ name, command }) => `${name} on ${object} for ${command}`),
    );
    const client = roleClients[role];
    findings.push(...(await checkRole(role, client, database, functions, openPolicies)));
  }
  const found = judged.tenantTables.length;
  if (found < minTenantTables) {
    findings.push({
      rule: 'min-tenant-tables',
      object: 'tenant tables',
      detail: `found ${String(found)}, expected at least ${String(minTenantTables)}`,
    });
  }

  const violations = findings
    .map(({ rule, object, detail }) => ({ rule, object, detail }))
    .sort((a, b) =>
      `${a.rule} ${a.object} ${a.detail}`.localeCompare(`${b.rule} ${b.object} ${b.detail}`),
    );
  const { tenantTables, globalTables, personTables } = judged;
  return { tenantTables, globalTables, personTables, violations };
}
