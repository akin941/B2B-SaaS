/**
 * The test of the gate (T8): isolation is broken in one way at a time, in a scratch database, and
 * the suite must go red on exactly the broken table, for every tenant table of the catalog; after
 * the change is undone in the same database it must be green again. A break no detector notices
 * is a failed gate.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RuleId } from '../../src/leak-gate/allowlist.ts';
import {
  CHECKS,
  runPolicyBehaviour,
  STATEMENTS,
  tableName,
  type Check,
  type Finding,
} from '../../src/leak-gate/behaviour.ts';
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
const READS: readonly Check[] = ['foreign-select', 'no-context-select', 'bad-context'];

interface Mutation {
  name: string;
  /** Run as app_owner, unless `superuser` is set. */
  mutate: (table: string) => string;
  revert: (table: string) => string;
  superuser?: true;
  /** The catalog rule that reports the table (or, for code, the object), or null if none does. */
  catalog: RuleId | null;
  /** Exactly the checks of the behaviour suite that report it. A part not named stays green. */
  behaviour: Partial<Record<Part, readonly Check[]>>;
}

/** Replaces the tenant policy. */
const policy = (definition: string): Pick<Mutation, 'mutate' | 'revert' | 'catalog'> => {
  const replace = (table: string, by: string) =>
    `DROP POLICY tenant_isolation ON ${table}; CREATE POLICY tenant_isolation ON ${table} ${by}`;
  return {
    mutate: (table) => replace(table, definition),
    revert: (table) => replace(table, CANONICAL),
    catalog: 'policy-exact',
  };
};

/** Adds a second, permissive policy: PostgreSQL combines them with OR. */
const extra = (definition: string): Pick<Mutation, 'mutate' | 'revert' | 'catalog'> => ({
  mutate: (table) => `CREATE POLICY extra ON ${table} ${definition}`,
  revert: (table) => `DROP POLICY extra ON ${table}`,
  catalog: 'policy-exact',
});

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
    behaviour: { runtime: ['bad-context'] },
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
    behaviour: { runtime: READS, owner: ['owner-access'] },
  },
  {
    name: 'second policy for SELECT',
    ...extra('FOR SELECT TO app_runtime USING (true)'),
    behaviour: { runtime: READS },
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
  {
    // Owned by the bootstrap superuser, whom FORCE does not hold back: the effect of BYPASSRLS.
    name: 'SECURITY DEFINER function over the table',
    superuser: true,
    mutate: (table) => `
      CREATE FUNCTION app.everything() RETURNS SETOF ${table} LANGUAGE sql SECURITY DEFINER
        SET search_path = '' AS 'SELECT * FROM ${table}';
      REVOKE EXECUTE ON FUNCTION app.everything() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app.everything() TO app_runtime`,
    revert: () => 'DROP FUNCTION app.everything()',
    catalog: 'definer-function',
    behaviour: { indirect: ['indirect-access'] },
  },
  {
    name: 'SECURITY DEFINER function that only counts',
    superuser: true,
    mutate: (table) => `
      CREATE FUNCTION app.everything() RETURNS bigint LANGUAGE sql SECURITY DEFINER
        SET search_path = '' AS 'SELECT count(*) FROM ${table}';
      REVOKE EXECUTE ON FUNCTION app.everything() FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app.everything() TO app_runtime`,
    revert: () => 'DROP FUNCTION app.everything()',
    catalog: 'definer-function',
    behaviour: { indirect: ['indirect-access'] },
  },
  {
    // The suite cannot know what to pass, so it refuses instead of leaving the function out.
    name: 'SECURITY DEFINER function with an argument',
    superuser: true,
    mutate: (table) => `
      CREATE FUNCTION app.everything(uuid) RETURNS SETOF ${table} LANGUAGE sql SECURITY DEFINER
        SET search_path = '' AS 'SELECT * FROM ${table} WHERE tenant_id = $1';
      REVOKE EXECUTE ON FUNCTION app.everything(uuid) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION app.everything(uuid) TO app_runtime`,
    revert: () => 'DROP FUNCTION app.everything(uuid)',
    catalog: 'definer-function',
    behaviour: { indirect: ['indirect-access'] },
  },
  {
    name: 'view with its owner’s rights',
    superuser: true,
    mutate: (table) => `
      CREATE VIEW app.everything AS SELECT * FROM ${table};
      GRANT SELECT ON app.everything TO app_runtime`,
    revert: () => 'DROP VIEW app.everything',
    catalog: 'view-invoker',
    behaviour: { indirect: ['indirect-access'] },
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

let template: ScratchDb;
let tables: string[];
/** Every check that a mutation turned red. */
const seen = new Set<Check>();
const summary: string[] = [];

beforeAll(async () => {
  template = await createTemplate();
  await withCopy(async (copy) => {
    tables = (await copy.audit()).tenantTables.map(tableName);
  });
  expect(tables.length).toBeGreaterThan(0);
});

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
describe.concurrent('a break of isolation', () => {
  it.each(MUTATIONS)('$name', async (mutation) => {
    const { name, mutate, revert, superuser, catalog, behaviour } = mutation;
    for (const table of tables) {
      await withCopy(async (copy) => {
        const client = superuser ? copy.superuser : copy.owner;

        await client.query(mutate(table));
        const { violations } = await copy.audit();
        const broken = await copy.behaviour(table);
        for (const part of PARTS) {
          const { findings } = broken[part];
          caught(name, table, part, findings);
          expect(checksOf(findings), `${table}, ${part}`).toEqual(
            [...(behaviour[part] ?? [])].sort(),
          );
          expect(findings.filter((finding) => finding.table !== table)).toEqual([]);
        }
        const rules = violations.map((violation) => violation.rule);
        report(name, table, 'catalog', rules);
        if (catalog === null) expect(rules).toEqual([]);
        else expect(rules).toContain(catalog);

        await client.query(revert(table));
        expect((await copy.audit()).violations).toEqual([]);
        const repaired = await copy.behaviour(table);
        for (const part of PARTS) {
          expect(repaired[part].findings, `${table}, ${part}, after the revert`).toEqual([]);
          expect(repaired[part].checked).toEqual([table]);
        }
      });
    }
  });

  it('is reported by every single statement when row-level security is off', async () => {
    for (const table of tables) {
      await withCopy(async (copy) => {
        await copy.owner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
        const { findings } = await runPolicyBehaviour(await copy.options(table));
        const blind = STATEMENTS.filter(
          (sql) => !findings.some(({ detail }) => detail.startsWith(`${sql}: `)),
        );
        // Without a condition they are run by a tenant without rows, whose name comes first.
        const other = findings.filter((f) => f.detail.startsWith('a tenant without rows: '));
        expect(
          blind.filter((sql) => !other.some(({ detail }) => detail.includes(`: ${sql}: `))),
        ).toEqual([]);
      });
    }
  });

  // The superuser stands for any role with BYPASSRLS: roles belong to the whole cluster, so the
  // suite neither makes one nor changes app_runtime.
  it('is reported when the application role bypasses row-level security', async () => {
    for (const table of tables) {
      await withCopy(async (copy) => {
        const { findings } = await runPolicyBehaviour({
          ...(await copy.options(table)),
          ...copy.executors(copy.superuser, 'superuser'),
        });
        caught('role that bypasses RLS', table, 'runtime', findings);
        expect(checksOf(findings)).toEqual([...EVERYTHING, 'truncate'].sort());
      });
    }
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
      expect(checked).toEqual(tables);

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
