/**
 * The test of the gate (T8): isolation is broken in one way at a time, in a scratch database, and
 * the suite must go red on exactly the broken table, for every tenant table of the catalog; after
 * the change is undone in the same database it must be green again. A break no detector notices
 * is a failed gate.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { afterAll, describe, expect, it } from 'vitest';
import type { RuleId } from '../../src/leak-gate/allowlist.ts';
import { runPolicyBehaviour, STATEMENTS } from '../../src/leak-gate/behaviour.ts';
import {
  CHECKS,
  keyColumns,
  quote,
  tableName,
  type Check,
  type Finding,
} from '../../src/leak-gate/bench.ts';
import { rowFactories, type RowFactories } from '../../src/leak-gate/rows.ts';
import { createTemplate, openCopy, type Copy } from './behaviour-database.ts';

const TENANT = `tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)`;
const CANONICAL = `FOR ALL TO app_runtime USING (${TENANT}) WITH CHECK (${TENANT})`;

type Part = 'runtime' | 'owner' | 'auth' | 'indirect';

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
const ALL_READS = [...READS, 'no-context-select', 'bad-context'] as const;

interface Subject {
  /** Another tenant table: both tenants have rows in it. */
  other: string;
  /** The primary key columns beside tenant_id, of the table and of the other one. */
  key: string;
  otherKey: string;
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
  behaviour: Partial<Record<Part, readonly Check[]>>;
}

/** Replaces the tenant policy. */
type Change = Pick<Mutation, 'mutate' | 'revert' | 'catalog'>;
const policy = (definition: string): Change => {
  const replace = (table: string, by: string) =>
    `DROP POLICY tenant_isolation ON ${table}; CREATE POLICY tenant_isolation ON ${table} ${by}`;
  return {
    mutate: (table) => replace(table, definition),
    revert: (table) => replace(table, CANONICAL),
    catalog: 'policy-exact',
  };
};

/** Adds a second, permissive policy: PostgreSQL combines them with OR. */
const extra = (definition: string | ((more: Subject) => string)): Change => ({
  mutate: (table, more) =>
    `CREATE POLICY extra ON ${table} ${typeof definition === 'string' ? definition : definition(more)}`,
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
  mutate: (table) => `${create.replaceAll('$table', table)}; ${grant}`,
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
      grant: `GRANT EXECUTE ON FUNCTION app.everything() TO ${role};
              GRANT USAGE ON SCHEMA app TO ${role}`,
      kind: 'FUNCTION app.everything(); REVOKE USAGE ON SCHEMA app FROM app_auth',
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
    ...extra(({ key }) => `FOR ALL TO app_runtime USING (concat(${key}) LIKE 'public%')`),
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

const MUTATIONS: readonly Mutation[] = [
  {
    name: 'row-level security disabled',
    mutate: (table) => `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
    revert: (table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
    catalog: 'rls-enabled',
    behaviour: { runtime: EVERYTHING, owner: ['owner-access'] },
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
  },
  {
    // Hidden from every UPDATE with a condition, which applies the SELECT policy as well.
    name: 'second policy for UPDATE',
    ...extra('FOR UPDATE TO app_runtime USING (true) WITH CHECK (true)'),
    behaviour: { runtime: ['foreign-update', 'tenant-move', 'no-context-update', 'bad-context'] },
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
  // time: once a row has it, a second run shows nothing.
  ...(['INSERT', 'UPDATE', 'DELETE'] as const).map((command): Mutation => {
    const row = command === 'DELETE' ? 'OLD' : 'NEW';
    return {
      name: `trigger after ${command} that changes rows of other tenants`,
      superuser: true,
      mutate: (table) => `
        ALTER TABLE ${table} ADD COLUMN touched boolean;
        CREATE FUNCTION app.meddle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
          SET search_path = '' AS $$BEGIN
            IF pg_catalog.pg_trigger_depth() = 1 THEN
              UPDATE ${table} SET touched = true WHERE tenant_id <> ${row}.tenant_id;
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
  },
  {
    // The error on a value that is in use tells one tenant about another's rows.
    name: 'unique constraint without tenant_id',
    mutate: (table, { key }) => `ALTER TABLE ${table} ADD CONSTRAINT global_key UNIQUE (${key})`,
    revert: (table) => `ALTER TABLE ${table} DROP CONSTRAINT global_key`,
    catalog: 'tenant-unique',
    behaviour: { runtime: ['shared-key'] },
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
    name: 'app_auth may read the table',
    mutate: (table) => `
      GRANT USAGE ON SCHEMA app TO app_auth; GRANT SELECT ON ${table} TO app_auth`,
    revert: (table) => `
      REVOKE USAGE ON SCHEMA app FROM app_auth; REVOKE SELECT ON ${table} FROM app_auth`,
    catalog: 'auth-grants',
    behaviour: { auth: ['auth-access'] },
  },
  {
    // Isolation is intact but unproven: a refused statement must not pass for an isolated one.
    // The catalog has no rule for a privilege that is missing.
    name: 'UPDATE and DELETE taken away without a word in the row factory',
    mutate: (table) => `REVOKE UPDATE, DELETE ON ${table} FROM app_runtime`,
    revert: (table) => `GRANT UPDATE, DELETE ON ${table} TO app_runtime`,
    catalog: null,
    behaviour: { runtime: ['own-row'] },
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
        return { table: tableName(table), key };
      }),
    );
  } finally {
    await copy.dispose();
  }
})();
const CASES = [...MUTATIONS, ...LIMITS].flatMap((mutation) =>
  tables.map(({ table, key }, i) => {
    const { table: other = '', key: otherKey = '' } = tables[(i + 1) % tables.length] ?? {};
    return { ...mutation, table, subject: { other, key, otherKey } };
  }),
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

const PARTS: readonly Part[] = ['runtime', 'owner', 'auth', 'indirect'];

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
        row: async (tx, tenantId) => {
          const { values, change } = await factory.row(tx, tenantId);
          const parent = (await target.row(tx, tenantId)).values;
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

describe.concurrent('a break of isolation', () => {
  it.each(CASES)('$name: $table', async (one) => {
    const { name, mutate, revert, superuser, refers, catalog, behaviour, table, subject } = one;
    await withCopy(async (copy) => {
      const client = superuser ? copy.superuser : copy.owner;

      await client.query(mutate(table, subject));
      const { violations } = await copy.audit();
      const factories = refers && referring(table, subject);
      const broken = await copy.behaviour(table, factories);
      for (const part of PARTS) {
        const { findings } = broken[part];
        caught(name, table, part, findings);
        expect(checksOf(findings), part).toEqual([...(behaviour[part] ?? [])].sort());
        expect(findings.filter((finding) => finding.table !== table)).toEqual([]);
      }
      const rules = violations.map((violation) => violation.rule);
      report(name, table, 'catalog', rules);
      if (catalog === null) expect(rules).toEqual([]);
      else expect(rules).toContain(catalog);

      await client.query(revert(table, subject));
      expect((await copy.audit()).violations).toEqual([]);
      const repaired = await copy.behaviour(table);
      for (const part of PARTS) {
        expect(repaired[part].findings, `${part}, after the revert`).toEqual([]);
        expect(repaired[part].checked).toEqual([table]);
      }
    });
  });

  it.each(tables)(
    'is reported by every single statement when row-level security is off: $table',
    async ({ table }) => {
      await withCopy(async (copy) => {
        await copy.owner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
        const { findings } = await runPolicyBehaviour(await copy.options(table));
        const blind = STATEMENTS.filter(
          (sql) => !findings.some(({ detail }) => detail.startsWith(`${sql}: `)),
        );
        expect(blind).toEqual([]);
      });
    },
  );

  it.each(
    tables.flatMap(
      ({ table }) =>
        [
          { table, part: 'owner', sql: `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY` },
          {
            table,
            part: 'auth',
            sql: `GRANT USAGE ON SCHEMA app TO app_auth;
              GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ${table} TO app_auth`,
          },
        ] as const,
    ),
  )('is reported by every single statement of the $part part: $table', async (one) => {
    await withCopy(async (copy) => {
      await copy.owner.query(one.sql);
      const { findings } = (await copy.behaviour(one.table))[one.part];
      const blind = STATEMENTS.filter(
        (sql) => !findings.some(({ detail }) => detail.startsWith(`${sql}: `)),
      );
      expect(blind).toEqual([]);
    });
  });

  // The superuser stands for any role with BYPASSRLS: roles belong to the whole cluster, so the
  // suite neither makes one nor changes app_runtime.
  it.each(tables)(
    'is reported when the application role bypasses row-level security: $table',
    async ({ table }) => {
      await withCopy(async (copy) => {
        const { findings } = await runPolicyBehaviour({
          ...(await copy.options(table)),
          ...copy.executors(copy.superuser, 'superuser'),
        });
        caught('role that bypasses RLS', table, 'runtime', findings);
        expect(checksOf(findings)).toEqual([...EVERYTHING, 'truncate'].sort());
      });
    },
  );

  it.each(
    tables.flatMap(({ table }) =>
      ['ON DELETE CASCADE ON UPDATE CASCADE', 'ON DELETE SET NULL (elsewhere)', ''].map(
        (action) => ({ table, action }),
      ),
    ),
  )('is not reported for a correct foreign key $action: $table', async ({ table, action }) => {
    await withCopy(async (copy) => {
      const subject = CASES.find((one) => one.table === table)?.subject;
      if (!subject) throw new Error('no case for the table');
      await copy.owner.query(
        `ALTER TABLE ${table} ADD COLUMN elsewhere uuid,
           ADD FOREIGN KEY (tenant_id, elsewhere)
             REFERENCES ${subject.other} (tenant_id, ${subject.otherKey}) ${action}`,
      );
      expect((await copy.audit()).violations).toEqual([]);
      const { runtime } = await copy.behaviour(table, referring(table, subject));
      expect(runtime.findings).toEqual([]);
      // A factory that leaves the reference empty would prove nothing about it.
      const empty = await runPolicyBehaviour(await copy.options(table));
      expect(checksOf(empty.findings)).toEqual(['invalid-factory']);
    });
  });

  it('a new table without a policy and without a row factory', async () => {
    await withCopy(async (copy) => {
      const table = 'app.newcomer';
      await copy.owner.query(
        `CREATE TABLE ${table} (tenant_id uuid NOT NULL, id uuid NOT NULL,
                                PRIMARY KEY (tenant_id, id))`,
      );
      const { violations } = await copy.audit();
      expect(violations.map((v) => `${v.rule} ${v.object}`)).toEqual([
        `policy-exact ${table}`,
        `rls-enabled ${table}`,
        `rls-forced ${table}`,
      ]);
      const { checked, findings } = await runPolicyBehaviour(await copy.options());
      caught('new table without a policy', table, 'runtime', findings);
      expect(findings).toEqual([expect.objectContaining({ check: 'missing-factory', table })]);
      expect(checked).toEqual(tables.map((t) => t.table));

      await copy.owner.query(`DROP TABLE ${table}`);
      expect((await copy.audit()).violations).toEqual([]);
      expect((await runPolicyBehaviour(await copy.options())).findings).toEqual([]);
    });
  });
});

// Needs the whole file to have run: with a name filter it fails.
it('every check about the database was turned red by some break', () => {
  console.log(['break | table | detector | reported as', ...summary.sort()].join('\n'));
  // Mistakes in the suite's own input, tested in behaviour-suite.db.test.ts.
  const input: Check[] = ['nothing-checked', 'stale-factory', 'invalid-factory'];
  expect(CHECKS.filter((check) => !seen.has(check))).toEqual(input);
});
