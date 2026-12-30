/**
 * The test of the gate (T8): isolation is broken in one way at a time, in a scratch database, and
 * the suite must go red on exactly the broken table, for every tenant table of the catalog; after
 * the change is undone in the same database it must be green again. A break no detector notices
 * is a failed gate.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { afterAll, describe, expect, it } from 'vitest';
import { ALLOWLIST, type RuleId } from '../../src/leak-gate/allowlist.ts';
import { runPolicyBehaviour, STATEMENTS } from '../../src/leak-gate/behaviour.ts';
import {
  CHECKS,
  keyColumns,
  quote,
  tableName,
  type Check,
  type Finding,
} from '../../src/leak-gate/bench.ts';
import { runGlobalBehaviour, runPreLoginBehaviour } from '../../src/leak-gate/shared.ts';
import { rowFactories, type RowFactories, type WritePrivilege } from '../../src/leak-gate/rows.ts';
import { createTemplate, openCopy, type Copy } from './behaviour-database.ts';
import { sharded } from '../shard.ts';

/** With `tenant_id` for the column that says whose the row is: `of` puts in that of the table. */
const TENANT = `tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)`;
const of = (sql: string, column: string) => sql.replace(/(?<!app\.)\btenant_id\b/g, column);
const CANONICAL = `FOR ALL TO app_runtime USING (${TENANT}) WITH CHECK (${TENANT})`;

type Part = 'runtime' | 'owner' | 'auth' | 'indirect' | 'global' | 'preLogin';

const FOREIGN: readonly Check[] = [
  ...(['foreign-select', 'foreign-update', 'foreign-delete', 'foreign-insert'] as const),
  'tenant-move',
];
const NO_CONTEXT: readonly Check[] = [
  ...(['no-context-select', 'no-context-update', 'no-context-delete'] as const),
  ...(['no-context-insert', 'bad-context'] as const),
];
const EVERYTHING = [...FOREIGN, ...NO_CONTEXT];
/** MERGE meets the rows it can see, and is stopped at them. */
const READS: readonly Check[] = ['foreign-select', 'foreign-update', 'foreign-delete'];
/** `SELECT … FOR UPDATE` asks for an UPDATE of any column: where there was none, one is enough. */
const LOCKS = ['foreign-select', 'no-context-select', 'bad-context'] as const;
const ALL_READS = [...READS, 'no-context-select', 'bad-context'] as const;

interface Subject {
  /** Another tenant table, with rows of both tenants, which app_runtime may delete from. */
  other: string;
  /** The primary key columns beside the tenant column, of the table and of the other one. */
  key: string;
  otherKey: string;
  /** Says whose a row of the table is. The other one is an ordinary table with `tenant_id`. */
  column: string;
  /** Whether the allowlist lets app_auth read it. */
  readable: boolean;
  /** What it lists for app_auth to read, or nothing. */
  authRead: string;
  /** Whether the allowlist pins what the application roles hold. */
  pinned: boolean;
  /** What the row factory says app_runtime may not do with it. */
  denied: readonly WritePrivilege[];
  /** What it holds instead of `UPDATE`, where that is not the whole table's. */
  update: string;
  /** app_runtime inserts named columns alone, so a column that a break adds is nobody's. */
  insertsByColumn: boolean;
  /** A trigger refuses every change, whoever makes it: the audit, but not `app.processed_event`. */
  guarded: boolean;
}

interface Mutation {
  name: string;
  /** Run as app_owner, unless `superuser` is set. */
  mutate: (table: string, more: Subject) => string;
  revert: (table: string, more: Subject) => string;
  superuser?: true;
  /** Adds the column `elsewhere`: the row factory must fill it with a row of the other table. */
  refers?: true;
  /** The catalog rule that reports the table (or, for code, the object), or null if none does. */
  catalog: RuleId | null;
  /** Exactly the checks of the behaviour suite that report it. A part not named stays green. */
  behaviour: Expected;
  /**
   * The same for an append-only table (app_runtime may neither UPDATE nor DELETE), where that changes
   * what is seen.
   */
  appendOnly?: Expected;
  /** The same for one where a trigger refuses both as well, to every role. */
  guarded?: Expected;
  /** The same for the tenant root, where it is another; or why the break has no meaning for it. */
  root?: Expected | string;
  /** The same for one that app_runtime may not UPDATE. */
  noUpdate?: Expected;
  /** The break shows only through this privilege: where it is denied, the catalog alone sees it. */
  only?: WritePrivilege;
  /** Only for tables where app_runtime has the privilege, or where it has not. */
  needs?: WritePrivilege | `no ${WritePrivilege}`;
  /** Where app_auth reads the table, its own suites report the break as well. */
  opensAuth?: true;
}
type Expected = Partial<Record<Part, readonly Check[]>>;

/** Replaces the tenant policy. */
type Change = Pick<Mutation, 'mutate' | 'revert' | 'catalog'>;
const policy = (definition: string): Change => {
  const replace = (table: string, by: string, { column }: Subject) =>
    `DROP POLICY tenant_isolation ON ${table};
     CREATE POLICY tenant_isolation ON ${table} ${of(by, column)}`;
  return {
    mutate: (table, more) => replace(table, definition, more),
    revert: (table, more) => replace(table, CANONICAL, more),
    catalog: 'policy-exact',
  };
};

/** Adds a second, permissive policy: PostgreSQL combines them with OR. */
const extra = (definition: string | ((more: Subject) => string)): Change => ({
  mutate: (table, more) =>
    `CREATE POLICY extra ON ${table}
     ${of(typeof definition === 'string' ? definition : definition(more), more.column)}`,
  revert: (table) => `DROP POLICY extra ON ${table}`,
  catalog: 'policy-exact',
});

/** True for every tenant that has rows, but not for one without. */
const hasRows = (other: string) => `EXISTS (SELECT FROM ${other})`;

/** An object of the superuser, whom no policy holds back: the effect of BYPASSRLS. */
const object = (
  name: string,
  { create, grant, kind }: Record<'create' | 'grant' | 'kind', string>,
  catalog: RuleId = 'view-invoker',
): Mutation => ({
  name,
  superuser: true,
  mutate: (table, { column }) => `${of(create, column).replaceAll('$table', table)}; ${grant}`,
  revert: () => `DROP ${kind}`,
  catalog,
  behaviour: { indirect: ['indirect-access'] },
});
const view = (name: string, query: string, grants = 'SELECT'): Mutation =>
  object(name, {
    create: `CREATE VIEW app.everything AS ${query}`,
    grant: `GRANT ${grants} ON app.everything TO app_runtime`,
    kind: 'VIEW app.everything',
  });
const definer = (name: string, returns: string, query: string, role = 'app_runtime'): Mutation =>
  object(
    name,
    {
      create: `CREATE FUNCTION app.everything() RETURNS ${returns} LANGUAGE sql SECURITY DEFINER
                 SET search_path = '' AS '${query}';
               REVOKE EXECUTE ON FUNCTION app.everything() FROM PUBLIC`,
      grant: `GRANT EXECUTE ON FUNCTION app.everything() TO ${role}`,
      kind: 'FUNCTION app.everything()',
    },
    'definer-function',
  );

/**
 * What only the catalog gate sees: the policy is open under a condition that the suite cannot
 * guess, or no statement here meets it. Pinned, so that the limits in README.md stay true.
 */
const LIMITS: readonly Mutation[] = [
  {
    name: 'limit: policy open under another setting',
    ...extra(`FOR ALL TO app_runtime USING (current_setting('app.support', true) = 'on')`),
    behaviour: {},
  },
  {
    name: 'limit: policy open to the rows of one fixed tenant',
    ...extra(`FOR ALL TO app_runtime USING (tenant_id = '00000000-0000-4000-8000-000000000001')`),
    behaviour: {},
  },
  {
    name: 'limit: policy open to rows with a certain content',
    ...extra(
      ({ key, column }) =>
        `FOR ALL TO app_runtime USING (concat(${key === '' ? column : key}) LIKE 'public%')`,
    ),
    behaviour: {},
  },
  {
    name: 'limit: no context falls back to a fixed tenant',
    ...policy(
      `FOR ALL TO app_runtime
       USING (tenant_id = coalesce(nullif(current_setting('app.tenant_id', true), '')::uuid,
                                   '00000000-0000-4000-8000-000000000001'))`,
    ),
    behaviour: {},
  },
];

/** The row cannot be made at all: every part that needs one says so. */
const BROKEN_FACTORY: Expected = {
  runtime: ['invalid-factory'],
  owner: ['invalid-factory'],
  auth: ['invalid-factory'],
  indirect: ['invalid-factory'],
};

const MUTATIONS: readonly Mutation[] = [
  {
    name: 'row-level security disabled',
    mutate: (table) => `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
    revert: (table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
    catalog: 'rls-enabled',
    behaviour: { runtime: EVERYTHING, owner: ['owner-access'] },
    opensAuth: true,
  },
  {
    name: 'policy USING (true) WITH CHECK (true)',
    ...policy('FOR ALL TO app_runtime USING (true) WITH CHECK (true)'),
    behaviour: { runtime: EVERYTHING },
  },
  {
    name: 'policy USING (true), the check kept',
    ...policy(`FOR ALL TO app_runtime USING (true) WITH CHECK (${TENANT})`),
    behaviour: {
      runtime: EVERYTHING.filter((c) => !c.endsWith('insert') && c !== 'tenant-move'),
    },
  },
  {
    name: 'policy WITH CHECK (true), the rest kept',
    ...policy(`FOR ALL TO app_runtime USING (${TENANT}) WITH CHECK (true)`),
    behaviour: { runtime: ['foreign-insert', 'tenant-move', 'no-context-insert', 'bad-context'] },
    // A new row shows it: where nobody may insert one, nor, in these tables, move one.
    only: 'INSERT',
  },
  {
    // PostgreSQL checks new rows with USING when a policy has no WITH CHECK, so nothing leaks and
    // no query can tell. Only the catalog gate sees that the contract is not followed.
    name: 'policy without a WITH CHECK clause',
    ...policy(`FOR ALL TO app_runtime USING (${TENANT})`),
    behaviour: {},
  },
  {
    name: 'policy without NULLIF',
    ...policy(
      `FOR ALL TO app_runtime
       USING (tenant_id = (SELECT current_setting('app.tenant_id', true)::uuid))
       WITH CHECK (tenant_id = (SELECT current_setting('app.tenant_id', true)::uuid))`,
    ),
    behaviour: { runtime: NO_CONTEXT },
  },
  {
    name: 'policy open when there is no context',
    ...policy(
      `FOR ALL TO app_runtime
       USING (${TENANT} OR nullif(current_setting('app.tenant_id', true), '') IS NULL)
       WITH CHECK (${TENANT} OR nullif(current_setting('app.tenant_id', true), '') IS NULL)`,
    ),
    behaviour: { runtime: NO_CONTEXT },
  },
  {
    // Nothing can leak, and nothing is proven: the positive control must refuse it.
    name: 'policy that shows nothing',
    ...policy(`FOR ALL TO app_runtime USING (false) WITH CHECK (${TENANT})`),
    behaviour: {
      ...{ runtime: ['own-visible'], owner: ['own-visible'] },
      ...{ auth: ['own-visible'], indirect: ['own-visible'] },
    },
  },
  {
    name: 'second policy for everything',
    ...extra('FOR ALL TO app_runtime USING (true)'),
    behaviour: { runtime: EVERYTHING },
  },
  {
    name: 'second policy for PUBLIC',
    ...extra('FOR SELECT USING (true)'),
    behaviour: { runtime: ALL_READS, owner: ['owner-access'] },
    opensAuth: true,
  },
  {
    name: 'second policy for SELECT',
    ...extra('FOR SELECT TO app_runtime USING (true)'),
    behaviour: { runtime: ALL_READS },
  },
  {
    name: 'second policy for INSERT',
    ...extra('FOR INSERT TO app_runtime WITH CHECK (true)'),
    behaviour: { runtime: ['foreign-insert', 'no-context-insert', 'bad-context'] },
    only: 'INSERT',
  },
  {
    // Hidden from every UPDATE with a condition, which applies the SELECT policy as well.
    name: 'second policy for UPDATE',
    ...extra('FOR UPDATE TO app_runtime USING (true) WITH CHECK (true)'),
    behaviour: { runtime: ['foreign-update', 'tenant-move', 'no-context-update', 'bad-context'] },
    only: 'UPDATE',
  },
  {
    // Hidden as well from an UPDATE with a condition: the new row must then be visible too.
    name: 'second policy that lets an own row leave',
    ...extra(`FOR UPDATE TO app_runtime USING (${TENANT}) WITH CHECK (true)`),
    behaviour: { runtime: ['tenant-move'] },
  },
  {
    name: 'second policy for DELETE',
    ...extra('FOR DELETE TO app_runtime USING (true)'),
    behaviour: { runtime: ['foreign-delete', 'no-context-delete', 'bad-context'] },
    only: 'DELETE',
  },
  // Open only to a tenant that has rows, so that one without rows notices nothing.
  {
    name: 'second policy for SELECT, for tenants with rows',
    ...extra(({ other }) => `FOR SELECT TO app_runtime USING (${hasRows(other)})`),
    behaviour: { runtime: READS },
  },
  {
    name: 'second policy for UPDATE, for tenants with rows',
    ...extra(
      ({ other }) => `FOR UPDATE TO app_runtime USING (${hasRows(other)}) WITH CHECK (${TENANT})`,
    ),
    behaviour: { runtime: ['foreign-update'] },
  },
  {
    name: 'second policy for DELETE, for tenants with rows',
    ...extra(({ other }) => `FOR DELETE TO app_runtime USING (${hasRows(other)})`),
    behaviour: { runtime: ['foreign-delete'] },
  },
  {
    name: 'second policy for INSERT, for tenants with rows',
    ...extra(({ other }) => `FOR INSERT TO app_runtime WITH CHECK (${hasRows(other)})`),
    behaviour: { runtime: ['foreign-insert'] },
    only: 'INSERT',
  },
  ...['<=', '>='].map((operator): Mutation => {
    const condition = TENANT.replace('=', operator);
    return {
      name: `policy that compares with ${operator}`,
      ...policy(`FOR ALL TO app_runtime USING (${condition}) WITH CHECK (${condition})`),
      behaviour: { runtime: [...FOREIGN] },
    };
  }),
  {
    // The runtime part stays green: app_runtime does not own the table, so the policy applies to
    // it with or without FORCE. Only the owner's own queries and the catalog show the loss, which
    // is why both layers are needed.
    name: 'FORCE removed',
    mutate: (table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`,
    revert: (table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
    catalog: 'rls-forced',
    behaviour: { owner: ['owner-access'] },
  },
  definer('SECURITY DEFINER function over the table', 'SETOF $table', 'SELECT * FROM $table'),
  definer('SECURITY DEFINER function that only counts', 'bigint', 'SELECT count(*) FROM $table'),
  definer(
    'SECURITY DEFINER function that returns one row',
    'SETOF $table',
    'SELECT * FROM $table LIMIT 1',
  ),
  definer(
    'SECURITY DEFINER function that tells whether there are rows',
    'boolean',
    'SELECT EXISTS (SELECT FROM $table)',
  ),
  definer(
    'SECURITY DEFINER function for app_auth only',
    'SETOF $table',
    'SELECT * FROM $table LIMIT 1',
    'app_auth',
  ),
  definer(
    'SECURITY DEFINER function that removes rows and tells nothing',
    'void',
    'DELETE FROM $table',
  ),
  // The suite cannot know what to pass, so it refuses instead of leaving the function out.
  object(
    'SECURITY DEFINER function with an argument',
    {
      create: `CREATE FUNCTION app.everything(uuid) RETURNS SETOF $table LANGUAGE sql
                 SECURITY DEFINER SET search_path = ''
                 AS 'SELECT * FROM $table WHERE tenant_id = $1';
               REVOKE EXECUTE ON FUNCTION app.everything(uuid) FROM PUBLIC`,
      grant: 'GRANT EXECUTE ON FUNCTION app.everything(uuid) TO app_runtime',
      kind: 'FUNCTION app.everything(uuid)',
    },
    'definer-function',
  ),
  view('view with its owner’s rights', 'SELECT * FROM $table'),
  view('view that shows one row', 'SELECT * FROM $table LIMIT 1'),
  view('view that can only be updated', 'SELECT * FROM $table', 'UPDATE'),
  view('view that can only be deleted from', 'SELECT * FROM $table', 'DELETE'),
  view('view that can only be inserted into', 'SELECT * FROM $table', 'INSERT'),
  object('materialized view with rows of others', {
    create: 'CREATE MATERIALIZED VIEW app.everything AS SELECT * FROM $table',
    grant: 'GRANT SELECT ON app.everything TO app_runtime',
    kind: 'MATERIALIZED VIEW app.everything',
  }),
  // Fired by a tenant's own statement, with the rights of the function's owner. The same value each
  // time: once a row has it, a second run shows nothing, and leaves the row alone. PostgreSQL checks
  // the foreign keys again of a row that one transaction changes twice, and a row that the suite left
  // dangling, with the keys off, would fail a table that refers to itself.
  ...(['INSERT', 'UPDATE', 'DELETE'] as const).map((command): Mutation => {
    const row = command === 'DELETE' ? 'OLD' : 'NEW';
    return {
      name: `trigger after ${command} that changes rows of other tenants`,
      superuser: true,
      mutate: (table, { column }) => `
        ALTER TABLE ${table} ADD COLUMN touched boolean;
        CREATE FUNCTION app.meddle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
          SET search_path = '' AS $$BEGIN
            IF pg_catalog.pg_trigger_depth() = 1 THEN
              UPDATE ${table} SET touched = true
                WHERE ${column} <> ${row}.${column} AND touched IS NOT true;
            END IF;
            RETURN NULL;
          END$$;
        REVOKE EXECUTE ON FUNCTION app.meddle() FROM PUBLIC;
        CREATE TRIGGER meddle AFTER ${command} ON ${table}
          FOR EACH ROW EXECUTE FUNCTION app.meddle()`,
      revert: (table) => `DROP FUNCTION app.meddle() CASCADE;
                          ALTER TABLE ${table} DROP COLUMN touched`,
      catalog: 'table-trigger',
      behaviour: {
        runtime:
          command === 'INSERT'
            ? ['side-effect']
            : ['side-effect', command === 'UPDATE' ? 'foreign-update' : 'foreign-delete'],
      },
      // Where the application may not do it, none of its statements fires the trigger.
      only: command,
      // The table's own trigger refuses the UPDATE of the other tenant's row, so the insert that fired it fails.
      ...(command === 'INSERT' && { guarded: BROKEN_FACTORY }),
      // Its one row is changed again and again, and shows the trigger's fixed value only once.
      ...(command === 'UPDATE' && { root: { runtime: ['side-effect'] as const } }),
    };
  }),
  // The key alone is not the tenant's: a row of one tenant can refer to a row of another, and the
  // action of the key then runs on it, without row-level security.
  ...['', 'ON DELETE CASCADE', 'ON DELETE SET NULL', 'ON UPDATE CASCADE'].map(
    (action): Mutation => ({
      name: `foreign key without tenant_id ${action}`.trim(),
      refers: true,
      mutate: (table, { other, otherKey }) =>
        `ALTER TABLE ${other} ADD CONSTRAINT global_key UNIQUE (${otherKey});
         ALTER TABLE ${table} ADD COLUMN elsewhere uuid REFERENCES ${other} (${otherKey}) ${action}`,
      revert: (table, { other }) =>
        `ALTER TABLE ${table} DROP COLUMN elsewhere;
         ALTER TABLE ${other} DROP CONSTRAINT global_key`,
      catalog: 'composite-fk',
      behaviour: { runtime: ['foreign-reference'] },
      root: 'refers to nothing',
    }),
  ),
  {
    // Another tenant cannot refer to the row, but its own tenant loses it when the parent goes.
    // The table's own references are dropped, and stay so: one that the default tenant cannot
    // satisfy would refuse the action by luck.
    name: 'foreign key that gives rows away',
    refers: true,
    mutate: (table, { other, otherKey }) =>
      `DO $$
       DECLARE k record;
       BEGIN
         FOR k IN SELECT conname FROM pg_constraint
                  WHERE contype = 'f' AND conrelid = '${table}'::regclass
         LOOP
           EXECUTE format('ALTER TABLE ${table} DROP CONSTRAINT %I', k.conname);
         END LOOP;
       END $$;
       ALTER TABLE ${table} ALTER tenant_id SET DEFAULT '00000000-0000-4000-8000-000000000001',
         ADD COLUMN elsewhere uuid,
         ADD FOREIGN KEY (tenant_id, elsewhere) REFERENCES ${other} (tenant_id, ${otherKey})
           ON DELETE SET DEFAULT`,
    revert: (table) => `ALTER TABLE ${table} ALTER tenant_id DROP DEFAULT, DROP COLUMN elsewhere`,
    catalog: 'fk-action',
    behaviour: { runtime: ['foreign-reference'] },
    root: 'refers to nothing',
  },
  {
    // The error on a value that is in use tells one tenant about another's rows.
    name: 'unique constraint without tenant_id',
    mutate: (table, { key }) => `ALTER TABLE ${table} ADD CONSTRAINT global_key UNIQUE (${key})`,
    revert: (table) => `ALTER TABLE ${table} DROP CONSTRAINT global_key`,
    catalog: 'tenant-unique',
    behaviour: { runtime: ['shared-key'] },
    root: 'its key is the tenant',
  },
  {
    name: 'TRUNCATE granted',
    mutate: (table) => `GRANT TRUNCATE ON ${table} TO app_runtime`,
    revert: (table) => `REVOKE TRUNCATE ON ${table} FROM app_runtime`,
    catalog: 'runtime-grants',
    behaviour: { runtime: ['truncate'] },
  },
  {
    // Row-level security still hides every row from it: the finding is that it is not refused.
    name: 'app_auth may read and write the table',
    mutate: (table) => `GRANT INSERT, UPDATE, DELETE, SELECT ON ${table} TO app_auth`,
    // Revoking the table's SELECT takes the columns with it, so those are granted again.
    revert: (table, { authRead }) =>
      `REVOKE INSERT, UPDATE, DELETE, SELECT ON ${table} FROM app_auth;
       ${authRead === '' ? '' : `GRANT ${authRead} ON ${table} TO app_auth`}`,
    catalog: 'auth-grants',
    behaviour: { auth: ['auth-access'] },
    opensAuth: true,
    root: 'app_auth reads some of its columns: a case of its own below',
  },
  // Isolation is intact but unproven: a refused statement must not pass for an isolated one. The
  // catalog has no rule for a privilege that is missing, where no entry lists them.
  {
    name: 'UPDATE taken away without a word in the row factory',
    mutate: (table) => `REVOKE UPDATE ON ${table} FROM app_runtime`,
    revert: (table, { update }) => `GRANT ${update} ON ${table} TO app_runtime`,
    catalog: null,
    // Nor can a row be moved then, which nobody said either.
    behaviour: { runtime: ['own-row', 'tenant-move'] },
    needs: 'UPDATE',
  },
  {
    name: 'DELETE taken away without a word in the row factory',
    mutate: (table) => `REVOKE DELETE ON ${table} FROM app_runtime`,
    revert: (table) => `GRANT DELETE ON ${table} TO app_runtime`,
    catalog: null,
    behaviour: { runtime: ['own-row'] },
    needs: 'DELETE',
  },
  {
    // The factory says so: a grant that does more than was reviewed is a finding.
    name: 'DELETE given where the row factory denies it',
    mutate: (table) => `GRANT DELETE ON ${table} TO app_runtime`,
    revert: (table) => `REVOKE DELETE ON ${table} FROM app_runtime`,
    catalog: 'exact-privileges',
    behaviour: {
      runtime: ['own-row', 'foreign-delete', 'no-context-delete', 'bad-context'],
    },
    needs: 'no DELETE',
  },
  {
    name: 'INSERT given where the row factory denies it',
    mutate: (table) => `GRANT INSERT ON ${table} TO app_runtime`,
    revert: (table) => `REVOKE INSERT ON ${table} FROM app_runtime`,
    catalog: 'exact-privileges',
    // The policy refuses another tenant's row, but not the privilege that was said to.
    behaviour: { runtime: ['own-row', 'foreign-insert', 'no-context-insert', 'bad-context'] },
    needs: 'no INSERT',
  },
  {
    // Every insert of the suite names more columns, and is refused as before.
    name: 'INSERT of one column given where the row factory denies it',
    mutate: (table, { column }) => `GRANT INSERT (${column}) ON ${table} TO app_runtime`,
    revert: (table, { column }) => `REVOKE INSERT (${column}) ON ${table} FROM app_runtime`,
    catalog: 'exact-privileges',
    behaviour: { runtime: ['own-row'] },
    needs: 'no INSERT',
  },
  {
    name: 'UPDATE given where the row factory denies it',
    mutate: (table) => `GRANT UPDATE ON ${table} TO app_runtime`,
    revert: (table) => `REVOKE UPDATE ON ${table} FROM app_runtime`,
    catalog: 'exact-privileges',
    // A lock (FOR UPDATE) is opened by the grant as well.
    behaviour: {
      runtime: [
        ...(['own-row', 'foreign-update', 'tenant-move', 'no-context-update'] as const),
        ...LOCKS,
      ],
    },
    needs: 'no UPDATE',
  },
  {
    name: 'UPDATE of whose the row is given where the row factory denies it',
    mutate: (table, { column }) => `GRANT UPDATE (${column}) ON ${table} TO app_runtime`,
    revert: (table, { column }) => `REVOKE UPDATE (${column}) ON ${table} FROM app_runtime`,
    catalog: 'exact-privileges',
    // The policy still refuses, but not the privilege that was said to.
    behaviour: { runtime: ['tenant-move'] },
    // Where no column could be updated, one is enough to lock rows with.
    noUpdate: { runtime: ['own-row', 'tenant-move', ...LOCKS] },
    needs: 'no MOVE',
  },
];

/** Every check that a mutation turned red. */
const seen = new Set<Check>();
const summary: string[] = [];

// While the file is collected, because every table is a case of its own.
const template: ScratchDb = await createTemplate();
const tables = await (async () => {
  const copy = await openCopy(template);
  try {
    const { tenantTables } = await copy.audit();
    if (tenantTables.length < 2) throw new Error('the cases need two tenant tables');
    return await Promise.all(
      tenantTables.map(async (table) => {
        const key = (await keyColumns(copy.owner, table)).map(quote).join(', ');
        const { tenantColumn: column, auth } = table;
        const name = tableName(table);
        const denied = rowFactories.get(name)?.denied ?? [];
        const entry = ALLOWLIST.find((item) => 'object' in item && item.object === name);
        const listed = entry && 'privileges' in entry ? entry.privileges.app_runtime : undefined;
        const update = listed?.find((privilege) => privilege.startsWith('UPDATE')) ?? 'UPDATE';
        const authRead = auth.find((privilege) => privilege.startsWith('SELECT')) ?? '';
        const pinned = listed !== undefined;
        const readable = auth.length > 0;
        const insertsByColumn = listed?.some((one) => one.startsWith('INSERT(')) ?? false;
        const found = { table: name, key, column, readable, authRead, pinned };
        const guarded = ALLOWLIST.some(
          (item) =>
            'object' in item &&
            item.object.endsWith('_append_only') &&
            item.trigger !== undefined &&
            item.object.startsWith(`${name}.`),
        );
        return { ...found, denied, update, insertsByColumn, guarded };
      }),
    );
  } finally {
    await copy.dispose();
  }
})();
const isRoot = ({ key }: Pick<Subject, 'key'>) => key === '';
/** Without what cannot show where the row factory says that app_runtime lacks the privilege. */
const visible = (checks: readonly Check[], { denied }: Subject) =>
  checks.filter(
    (check) =>
      !(denied.includes('INSERT') && check.endsWith('-insert')) &&
      !(denied.includes('UPDATE') && check.endsWith('-update')) &&
      !(denied.includes('DELETE') && check.endsWith('-delete')) &&
      !(denied.includes('MOVE') && check === 'tenant-move'),
  );

const isAppendOnly = ({ denied }: Pick<Subject, 'denied'>) =>
  denied.includes('UPDATE') && denied.includes('DELETE');

/** What each part reports of this break on this table. */
function expectedOf(mutation: Mutation, subject: Subject): Expected {
  const { behaviour, root, opensAuth, only, needs, appendOnly, guarded } = mutation;
  if (guarded && subject.guarded) return guarded;
  if (appendOnly && isAppendOnly(subject)) return appendOnly;
  if (mutation.noUpdate && subject.denied.includes('UPDATE')) return mutation.noUpdate;
  if (only !== undefined && subject.denied.includes(only)) return {};
  const all = isRoot(subject) && typeof root === 'object' ? root : behaviour;
  // Of a break of the privilege itself nothing is left out. `needs: 'UPDATE'` only picks tables.
  const own =
    all.runtime && (needs === undefined || needs === 'UPDATE')
      ? { ...all, runtime: visible(all.runtime, subject) }
      : all;
  if (!subject.readable || !opensAuth) return own;
  return { ...own, auth: ['auth-access'], preLogin: ['auth-access'] };
}

const subjects = tables.map(({ table, ...rest }, i) => {
  // The next one whose rows can go: what an action of a foreign key does shows only then.
  const others = [...tables.slice(i + 1), ...tables.slice(0, i)];
  const { table: other = '', key: otherKey = '' } =
    others.find((one) => !one.denied.includes('DELETE')) ?? {};
  if (other === '') throw new Error('the cases need two tables that app_runtime may delete from');
  return { table, subject: { other, otherKey, ...rest } };
});
const ordinary = subjects.filter(({ subject }) => !isRoot(subject));
function applies({ root, needs }: Mutation, subject: Subject): boolean {
  if (typeof root === 'string' && isRoot(subject)) return false;
  if (needs === undefined) return true;
  const lacks = subject.denied.some((privilege) => needs.endsWith(privilege));
  return needs.startsWith('no ') ? lacks : !lacks;
}
const CASES = [...MUTATIONS, ...LIMITS].flatMap((mutation) =>
  subjects
    .filter(({ subject }) => applies(mutation, subject))
    .map(({ table, subject }) => ({
      ...mutation,
      table,
      subject,
      expected: expectedOf(mutation, subject),
    })),
);

afterAll(async () => {
  await template.drop();
});

async function withCopy(work: (copy: Copy) => Promise<void>): Promise<void> {
  const copy = await openCopy(template);
  try {
    await work(copy);
  } finally {
    await copy.dispose();
  }
}

const PARTS: readonly Part[] = ['runtime', 'owner', 'auth', 'indirect', 'global', 'preLogin'];

/** As whoever added the column would: the row factory fills it. */
const writable = (table: string) => `GRANT INSERT (elsewhere) ON ${table} TO app_runtime`;

const checksOf = (findings: readonly Finding[]): Check[] =>
  [...new Set(findings.map((finding) => finding.check))].sort();

/** A detector that stays green is not listed. */
function report(name: string, table: string, detector: string, by: readonly string[]) {
  if (by.length > 0) summary.push(`${name} | ${table} | ${detector} | ${by.join(', ')}`);
}

/** Records what caught the break, for the summary and for the test that no check is idle. */
function caught(name: string, table: string, detector: string, findings: readonly Finding[]) {
  for (const { check } of findings) seen.add(check);
  report(name, table, detector, checksOf(findings));
}

/**
 * The time budget of one case, which builds a database and runs the suites on it several times,
 * beside seven others. The rule for the number: docs/process/CI_GATES.md.
 */
const CASE_TIMEOUT = 240_000;

// The databases are separate and no case changes a role, so the cases do not disturb each other.
/** The row factories, with that of the table filling `elsewhere` as well. */
function referring(table: string, { other, otherKey }: Subject): RowFactories {
  const [factory, target] = [rowFactories.get(table), rowFactories.get(other)];
  if (!factory || !target) throw new Error('no row factory');
  return new Map([
    ...rowFactories,
    [
      table,
      {
        ...factory,
        row: async (tx, tenantId, auth) => {
          const { values, change } = await factory.row(tx, tenantId, auth);
          const parent = (await target.row(tx, tenantId, auth)).values;
          const columns = ['tenant_id', ...Object.keys(parent)].map(quote).join(', ');
          const places = Object.keys(parent).map((_, i) => `, $${String(i + 2)}`);
          await tx.query(`INSERT INTO ${other} (${columns}) VALUES ($1${places.join('')})`, [
            tenantId,
            ...Object.values(parent),
          ]);
          return { values: { ...values, elsewhere: parent[otherKey.replaceAll('"', '')] }, change };
        },
      },
    ],
  ]);
}

describe.concurrent('a break of isolation', { timeout: CASE_TIMEOUT }, () => {
  it.each(taken.cases)('$name: $table', async (one) => {
    const { name, mutate, revert, superuser, refers, catalog, expected, table, subject } = one;
    await withCopy(async (copy) => {
      const client = superuser ? copy.superuser : copy.owner;

      await client.query(mutate(table, subject));
      if (refers && subject.insertsByColumn) await client.query(writable(table));
      const { violations } = await copy.audit();
      const factories = refers && referring(table, subject);
      const broken = await copy.behaviour(table, factories);
      for (const part of PARTS) {
        const { findings } = broken[part];
        caught(name, table, part, findings);
        expect(checksOf(findings), part).toEqual([...(expected[part] ?? [])].sort());
        expect(findings.filter((finding) => finding.table !== table)).toEqual([]);
      }
      const rules = violations.map((violation) => violation.rule);
      report(name, table, 'catalog', rules);
      // Where an entry lists the privileges, a difference in them is one of its own.
      if (catalog === null) expect(rules).toEqual(subject.pinned ? ['exact-privileges'] : []);
      else if (catalog === 'auth-grants' && subject.readable) {
        expect(rules).toEqual(['exact-privileges']);
      } else expect(rules).toContain(catalog);

      await client.query(revert(table, subject));
      expect((await copy.audit()).violations).toEqual([]);
      const repaired = await copy.behaviour(table);
      for (const part of PARTS) {
        expect(repaired[part].findings, `${part}, after the revert`).toEqual([]);
        const tried = part === 'global' ? false : part === 'preLogin' ? subject.readable : true;
        expect(repaired[part].checked, part).toEqual(tried ? [table] : []);
      }
    });
  });

  /** Statements that a missing privilege refuses there, whatever the policies are. */
  const refusedAnyway = (subject: Subject) =>
    STATEMENTS.filter(
      (sql) =>
        // Also a lock (FOR UPDATE) and the second half of an upsert or a MERGE.
        (subject.denied.includes('INSERT') && /INSERT|^COPY \$table \(/.test(sql)) ||
        (subject.denied.includes('UPDATE') && sql.includes('UPDATE')) ||
        (subject.denied.includes('DELETE') && sql.includes('DELETE')) ||
        (subject.denied.includes('MOVE') && sql.includes('SET $owner')),
    );

  it.each(taken.withoutRls)(
    'is reported by every single statement when row-level security is off: $table',
    async ({ table, subject }) => {
      await withCopy(async (copy) => {
        await copy.owner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
        const { findings } = await runPolicyBehaviour(await copy.options(table));
        const blind = STATEMENTS.filter(
          (sql) => !findings.some(({ detail }) => detail.startsWith(`${sql}: `)),
        );
        expect(blind).toEqual(refusedAnyway(subject));
      });
    },
  );

  it.each(taken.ownerAuth)(
    'is reported by every single statement of the $part part: $table',
    async (one) => {
      await withCopy(async (copy) => {
        await copy.owner.query(one.sql);
        const { findings } = (await copy.behaviour(one.table))[one.part];
        const blind = STATEMENTS.filter(
          (sql) => !findings.some(({ detail }) => detail.startsWith(`${sql}: `)),
        );
        expect(blind).toEqual([]);
      });
    },
  );

  // The superuser stands for any role with BYPASSRLS: roles belong to the whole cluster, so the
  // suite neither makes one nor changes app_runtime.
  it.each(taken.bypass)(
    'is reported when the application role bypasses row-level security: $table',
    async ({ table, subject }) => {
      await withCopy(async (copy) => {
        const { findings } = await runPolicyBehaviour({
          ...(await copy.options(table)),
          ...copy.executors(copy.superuser, 'superuser'),
        });
        caught('role that bypasses RLS', table, 'runtime', findings);
        // Nor does a privilege hold it back, which the factory of some tables says it does.
        const more: Check[] = subject.denied.some((one) => one !== 'MOVE')
          ? ['own-row', 'truncate']
          : ['truncate'];
        expect(checksOf(findings)).toEqual([...EVERYTHING, ...more].sort());
      });
    },
  );

  it.each(taken.correctKeys)(
    'is not reported for a correct foreign key $action: $table',
    async ({ table, action, refused }) => {
      await withCopy(async (copy) => {
        const subject = ordinary.find((one) => one.table === table)?.subject;
        if (!subject) throw new Error('no case for the table');
        await copy.owner.query(
          `ALTER TABLE ${table} ADD COLUMN elsewhere uuid,
           ADD FOREIGN KEY (tenant_id, elsewhere)
             REFERENCES ${subject.other} (tenant_id, ${subject.otherKey}) ${action}`,
        );
        // An action is a finding of the catalog, whether or not it can do harm today.
        if (subject.insertsByColumn) await copy.owner.query(writable(table));
        const rules = (await copy.audit()).violations.map(({ rule }) => rule);
        // The entry lists the columns: one more is a difference of its own.
        const wider = subject.insertsByColumn ? ['exact-privileges'] : [];
        expect(rules).toEqual([...wider, ...(action === '' ? [] : ['fk-cascade'])]);
        const { runtime } = await copy.behaviour(table, referring(table, subject));
        // The action would rewrite or remove an audit record, which its trigger refuses.
        if (refused) expect(checksOf(runtime.findings)).toEqual(['foreign-reference']);
        else expect(runtime.findings).toEqual([]);
        // A factory that leaves the reference empty would prove nothing about it.
        const empty = await runPolicyBehaviour(await copy.options(table));
        expect(checksOf(empty.findings)).toEqual(['invalid-factory']);
      });
    },
  );

  it.each(taken.newTables)(
    'a new table without a policy and without a row factory',
    async (table) => {
      await withCopy(async (copy) => {
        await copy.owner.query(
          `CREATE TABLE ${table} (tenant_id uuid NOT NULL, id uuid NOT NULL,
                                PRIMARY KEY (tenant_id, id))`,
        );
        const { violations } = await copy.audit();
        expect(violations.map((v) => `${v.rule} ${v.object}`)).toEqual([
          `policy-exact ${table}`,
          `rls-enabled ${table}`,
          `rls-forced ${table}`,
          'runtime-role app_runtime',
        ]);
        const { checked, findings } = await runPolicyBehaviour(await copy.options());
        caught('new table without a policy', table, 'runtime', findings);
        expect(findings).toEqual([expect.objectContaining({ check: 'missing-factory', table })]);
        expect(checked).toEqual(tables.map((t) => t.table));

        await copy.owner.query(`DROP TABLE ${table}`);
        expect((await copy.audit()).violations).toEqual([]);
        expect((await runPolicyBehaviour(await copy.options())).findings).toEqual([]);
      });
    },
  );
});

/**
 * The policies that look into another table, and what app_auth and a tenant may do with the tables
 * these are on. Both suites run on every table: what a break opens beside its own table is part of
 * what is expected, and shows that the inner table's policy is the one that limits the outer one.
 */
const PERSON = `(SELECT nullif(current_setting('app.user_id', true), '')::uuid)`;
const [USERS, MEMBERS, TENANTS] = ['app.app_user', 'app.membership', 'app.tenant'];
const PLATFORM = 'app.platform_audit_event';
const ACTIVE = 'app.active_tenant';
const OWN = `user_id = ${PERSON}`;
const MEMBER_OF = `EXISTS (SELECT FROM ${MEMBERS} m WHERE m.tenant_id = tenant.id)`;
const MEMBER_HERE = `EXISTS (SELECT FROM ${MEMBERS} m WHERE m.user_id = app_user.id)`;

interface SharedBreak {
  name: string;
  mutate: string;
  revert: string;
  /** The rule and the object of the catalog gate. */
  catalog: readonly [RuleId, string];
  /** `check table`, exactly. */
  global?: readonly string[];
  preLogin?: readonly string[];
}
const using = (policyName: string, table: string, right: string) => (wrong: string) => ({
  name: `${policyName} on ${table} USING (${wrong.replace(/\s+/g, ' ')})`,
  mutate: `ALTER POLICY ${policyName} ON ${table} USING (${wrong})`,
  revert: `ALTER POLICY ${policyName} ON ${table} USING (${right})`,
  catalog: ['policy-exact', table] as const,
});
const account = using('own_account', USERS, `id = ${PERSON}`);
const members = using('own_memberships', MEMBERS, OWN);
const own = using('own_tenants', TENANTS, MEMBER_OF);
const people = using('tenant_members', USERS, MEMBER_HERE);
const active = using('own_active_tenant', ACTIVE, OWN);
const granted = (privilege: string, table: string, role: string) => ({
  name: `${privilege} on ${table} granted to ${role}`,
  mutate: `GRANT ${privilege} ON ${table} TO ${role}`,
  revert: `REVOKE ${privilege} ON ${table} FROM ${role}`,
  catalog: ['exact-privileges', table] as const,
});
const BOTH_OPEN = [`auth-access ${MEMBERS}`, `auth-access ${TENANTS}`];
const SHARED: readonly SharedBreak[] = [
  { ...members('true'), preLogin: BOTH_OPEN },
  {
    ...members(`user_id = (SELECT current_setting('app.user_id', true)::uuid)`),
    preLogin: BOTH_OPEN,
  },
  { ...members(`${OWN} OR ${PERSON} IS NULL`), preLogin: BOTH_OPEN },
  { ...members(`${OWN} OR ${TENANT}`), preLogin: BOTH_OPEN },
  { ...members(OWN.replace('=', '<=')), preLogin: BOTH_OPEN },
  { ...members(OWN.replace('=', '>=')), preLogin: BOTH_OPEN },
  // Nothing leaks and nothing is proven.
  { ...members('false'), preLogin: [`own-visible ${MEMBERS}`, `own-visible ${TENANTS}`] },
  { ...own('true'), preLogin: [`auth-access ${TENANTS}`] },
  { ...own(`EXISTS (SELECT FROM ${MEMBERS})`), preLogin: [`auth-access ${TENANTS}`] },
  { ...own('false'), preLogin: [`own-visible ${TENANTS}`] },
  // One missing condition would then change everybody, or everybody but the one it was meant for.
  { ...account('true'), global: [`global-access ${USERS}`] },
  { ...account(`id = ${PERSON} OR ${PERSON} IS NULL`), global: [`global-access ${USERS}`] },
  { ...account('false'), global: [`global-access ${USERS}`] },
  { ...granted('UPDATE (id)', USERS, 'app_auth'), global: [`global-access ${USERS}`] },
  { ...people('true'), global: [`global-access ${USERS}`] },
  { ...people(`EXISTS (SELECT FROM ${MEMBERS})`), global: [`global-access ${USERS}`] },
  { ...people('false'), global: [`own-visible ${USERS}`] },
  // The tenant policy of the inner table: a tenant then sees the people of every other one.
  { ...using('tenant_isolation', MEMBERS, TENANT)('true'), global: [`global-access ${USERS}`] },
  {
    name: `row-level security disabled on ${MEMBERS}`,
    mutate: `ALTER TABLE ${MEMBERS} DISABLE ROW LEVEL SECURITY`,
    revert: `ALTER TABLE ${MEMBERS} ENABLE ROW LEVEL SECURITY`,
    catalog: ['rls-enabled', MEMBERS],
    ...{ global: [`global-access ${USERS}`], preLogin: BOTH_OPEN },
  },
  ...(['DISABLE', 'NO FORCE'] as const).map((change) => ({
    name: `${change} ROW LEVEL SECURITY on ${USERS}`,
    mutate: `ALTER TABLE ${USERS} ${change} ROW LEVEL SECURITY`,
    revert: `ALTER TABLE ${USERS} ${change === 'DISABLE' ? 'ENABLE' : 'FORCE'} ROW LEVEL SECURITY`,
    catalog: [change === 'DISABLE' ? 'rls-enabled' : 'rls-forced', USERS] as const,
    global: [`global-access ${USERS}`],
  })),
  ...['INSERT', 'UPDATE', 'DELETE'].flatMap((privilege): SharedBreak[] => [
    { ...granted(privilege, MEMBERS, 'app_auth'), preLogin: [`auth-access ${MEMBERS}`] },
    { ...granted(privilege, TENANTS, 'app_auth'), preLogin: [`auth-access ${TENANTS}`] },
    { ...granted(privilege, USERS, 'app_runtime'), global: [`global-access ${USERS}`] },
  ]),
  { ...granted('DELETE', USERS, 'app_auth'), global: [`global-access ${USERS}`] },
  {
    ...granted('TRUNCATE', USERS, 'app_runtime'),
    ...{ catalog: ['runtime-grants', USERS], global: [`global-access ${USERS}`] },
  },
  ...['SELECT (id)', 'UPDATE (reason_code)', 'DELETE'].map((privilege): SharedBreak => ({
    ...granted(privilege, PLATFORM, 'app_auth'),
    global: [`global-access ${PLATFORM}`],
  })),
  ...['INSERT', 'SELECT (id)', 'DELETE'].map((privilege): SharedBreak => ({
    ...granted(privilege, PLATFORM, 'app_runtime'),
    global: [`global-access ${PLATFORM}`],
  })),
  ...(['DISABLE', 'NO FORCE'] as const).map((change) => ({
    name: `${change} ROW LEVEL SECURITY on ${PLATFORM}`,
    mutate: `ALTER TABLE ${PLATFORM} ${change} ROW LEVEL SECURITY`,
    revert: `ALTER TABLE ${PLATFORM} ${change === 'DISABLE' ? 'ENABLE' : 'FORCE'} ROW LEVEL SECURITY`,
    catalog: [change === 'DISABLE' ? 'rls-enabled' : 'rls-forced', PLATFORM] as const,
    global: [`global-access ${PLATFORM}`],
  })),
  // The table of a person: whoever could set another one's row would choose a tenant for them.
  ...[
    'true',
    `${OWN} OR ${PERSON} IS NULL`,
    `user_id = (SELECT current_setting('app.user_id', true)::uuid)`,
    `${OWN} OR ${TENANT}`,
    OWN.replace('=', '<='),
    OWN.replace('=', '>='),
  ].map((wrong): SharedBreak => ({ ...active(wrong), preLogin: [`auth-access ${ACTIVE}`] })),
  { ...active('false'), preLogin: [`own-visible ${ACTIVE}`] },
  {
    name: `own_active_tenant on ${ACTIVE} WITH CHECK (true)`,
    mutate: `ALTER POLICY own_active_tenant ON ${ACTIVE} WITH CHECK (true)`,
    revert: `ALTER POLICY own_active_tenant ON ${ACTIVE} WITH CHECK (${OWN})`,
    catalog: ['policy-exact', ACTIVE],
    preLogin: [`auth-access ${ACTIVE}`],
  },
  ...['SELECT', 'SELECT (session_ref)', 'INSERT', 'UPDATE', 'DELETE'].map(
    (privilege): SharedBreak => ({
      ...granted(privilege, ACTIVE, 'app_runtime'),
      preLogin: [`auth-access ${ACTIVE}`],
    }),
  ),
  ...['UPDATE (user_id)', 'UPDATE (session_ref)'].map((privilege): SharedBreak => ({
    ...granted(privilege, ACTIVE, 'app_auth'),
    preLogin: [`auth-access ${ACTIVE}`],
  })),
  ...(['app_runtime', 'app_auth'] as const).map((role): SharedBreak => ({
    ...granted('TRUNCATE', ACTIVE, role),
    ...{ catalog: ['runtime-grants', ACTIVE], preLogin: [`auth-access ${ACTIVE}`] },
  })),
  ...(['DISABLE', 'NO FORCE'] as const).map((change) => ({
    name: `${change} ROW LEVEL SECURITY on ${ACTIVE}`,
    mutate: `ALTER TABLE ${ACTIVE} ${change} ROW LEVEL SECURITY`,
    revert: `ALTER TABLE ${ACTIVE} ${change === 'DISABLE' ? 'ENABLE' : 'FORCE'} ROW LEVEL SECURITY`,
    catalog: [change === 'DISABLE' ? 'rls-enabled' : 'rls-forced', ACTIVE] as const,
    preLogin: [`auth-access ${ACTIVE}`],
  })),
  // A list that is the same for every tenant: nobody but the deploy writes it, and all of it shows.
  ...['app.permission', 'app.module'].flatMap((table): SharedBreak[] => [
    ...['INSERT', 'UPDATE (key)', 'DELETE'].map((privilege): SharedBreak => ({
      ...granted(privilege, table, 'app_runtime'),
      global: [`global-access ${table}`],
    })),
    ...['SELECT (key)', 'INSERT'].map((privilege): SharedBreak => ({
      ...granted(privilege, table, 'app_auth'),
      global: [`global-access ${table}`],
    })),
    {
      ...granted('TRUNCATE', table, 'app_runtime'),
      ...{ catalog: ['runtime-grants', table], global: [`global-access ${table}`] },
    },
    { ...using('read_all', table, 'true')('false'), global: [`own-visible ${table}`] },
    {
      ...using('read_all', table, 'true')(`key LIKE '%1%'`),
      global: [`own-visible ${table}`],
    },
  ]),
  {
    name: 'the migration journal opened to a tenant',
    mutate: `GRANT USAGE ON SCHEMA migrations TO app_runtime;
             GRANT SELECT ON migrations.file_hash TO app_runtime`,
    revert: `REVOKE USAGE ON SCHEMA migrations FROM app_runtime;
             REVOKE SELECT ON migrations.file_hash FROM app_runtime`,
    catalog: ['exact-privileges', 'migrations.file_hash'],
    global: ['global-access migrations.file_hash'],
  },
];

/*
 * The cases are listed here, after all of them are declared. The callbacks of the `describe`s run
 * after the whole file, so both read `taken`.
 */

/** Every part of app_runtime, then what app_auth may, for every tenant table. */
const OWNER_AUTH = tables.flatMap(
  ({ table, readable }) =>
    [
      { table, part: 'owner', sql: `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY` },
      {
        table,
        part: 'auth',
        // Where app_auth may read the table and must find nothing, no rows are no finding: there
        // a policy opens it as well. Elsewhere it is one that the statement is not refused.
        sql: `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ${table} TO app_auth;
              ${readable ? `CREATE POLICY everything ON ${table} TO app_auth USING (true) WITH CHECK (true)` : ''}`,
      },
    ] as const,
);

/** Foreign keys that are no break, of every table but the tenant root. */
const CORRECT_KEYS = ordinary.flatMap(({ table, subject }) =>
  ['ON DELETE CASCADE ON UPDATE CASCADE', 'ON DELETE SET NULL (elsewhere)', ''].map((action) => ({
    table,
    action,
    refused: action !== '' && subject.guarded,
  })),
);

/** A table that a migration added and nobody took care of. */
const NEWCOMER = ['app.newcomer'];

/** The key of a case: by table first, so that each table is spread over the shards. */
const keyOf = (group: string, table: string, name = '') => `${table} | ${group} | ${name}`;

interface Listed<T> {
  items: readonly T[];
  key: (item: T) => string;
  /** The checks the case expects `caught` to record. */
  checks?: (item: T) => readonly string[];
}
const listed = <T>(items: readonly T[], key: Listed<T>['key'], checks?: Listed<T>['checks']) => ({
  units: items.map((item) => ({ key: key(item), checks: checks?.(item) ?? [] })),
  take: () => items.filter((item) => mine.takes(key(item))),
});

const groups = {
  cases: listed(
    CASES,
    (one) => keyOf('break', one.table, one.name),
    (one) => Object.values(one.expected).flat(),
  ),
  withoutRls: listed(subjects, ({ table }) => keyOf('statements without RLS', table)),
  ownerAuth: listed(OWNER_AUTH, (one) => keyOf(`statements of ${one.part}`, one.table)),
  bypass: listed(
    subjects,
    ({ table }) => keyOf('bypass', table),
    () => [...EVERYTHING, 'truncate'],
  ),
  correctKeys: listed(CORRECT_KEYS, (one) => keyOf('correct key', one.table, one.action)),
  newTables: listed(
    NEWCOMER,
    (table) => keyOf('new table', table),
    () => ['missing-factory'],
  ),
  shared: listed(
    SHARED,
    (one) => keyOf('shared', one.catalog[1], one.name),
    (one) =>
      [...(one.global ?? []), ...(one.preLogin ?? [])].map((pair) => pair.split(' ')[0] ?? ''),
  ),
};
const mine = sharded(Object.values(groups).flatMap((group) => group.units));
const taken = {
  cases: groups.cases.take(),
  withoutRls: groups.withoutRls.take(),
  ownerAuth: groups.ownerAuth.take(),
  bypass: groups.bypass.take(),
  correctKeys: groups.correctKeys.take(),
  newTables: groups.newTables.take(),
  shared: groups.shared.take(),
};
console.log(mine.summary());

describe.concurrent(
  'a break of what a person or a tenant may see across tables',
  { timeout: CASE_TIMEOUT },
  () => {
    it.each(taken.shared)('$name', async (one) => {
      await withCopy(async (copy) => {
        const run = async () => {
          const options = await copy.shared();
          return {
            global: (await runGlobalBehaviour(options)).findings,
            preLogin: (await runPreLoginBehaviour(options)).findings,
          };
        };
        const pairs = (findings: readonly Finding[]) =>
          [...new Set(findings.map(({ check, table }) => `${check} ${table}`))].sort();

        await copy.owner.query(one.mutate);
        const { violations } = await copy.audit();
        expect(violations.map(({ rule, object }) => `${rule} ${object}`)).toContain(
          one.catalog.join(' '),
        );
        const broken = await run();
        for (const part of ['global', 'preLogin'] as const) {
          caught(one.name, one.catalog[1], part, broken[part]);
          expect(pairs(broken[part]), part).toEqual([...(one[part] ?? [])].sort());
        }

        await copy.owner.query(one.revert);
        expect((await copy.audit()).violations).toEqual([]);
        expect(await run()).toEqual({ global: [], preLogin: [] });
      });
    });
  },
);

// Needs the whole file to have run: with a name filter it fails. In a sharded run it is of part 1,
// which has the cases that report every check.
it.each(mine.takesCoverage ? ['every check'] : [])(
  '%s about the database was turned red by some break',
  () => {
    console.log(['break | table | detector | reported as', ...summary.sort()].join('\n'));
    // Mistakes in the suite's own input, tested in behaviour-suite.db.test.ts. `invalid-factory` is
    // not among them: a break of an append-only table makes its row impossible to insert.
    const input: Check[] = ['nothing-checked', 'stale-factory'];
    expect(CHECKS.filter((check) => !seen.has(check))).toEqual(input);
  },
);
