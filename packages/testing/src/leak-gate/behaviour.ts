/**
 * The behaviour leak gate: real statements as the application roles, against rows of another
 * tenant. The catalog gate (catalog.ts) judges how isolation is declared, this one whether it
 * works. No statement here carries a tenant condition of its own, so only row-level security can
 * keep the rows apart, and every statement is also shown to reach the tenant's OWN rows: a suite
 * that passes because nothing is visible proves nothing.
 *
 * It expects a scratch database in which foreign keys are not enforced: they are no isolation,
 * and their errors would hide what a statement without a condition reaches.
 */
import { randomUUID } from 'node:crypto';
import {
  Bench,
  eachTable,
  INSERT,
  oneLine,
  outcomeOf,
  ownVisible,
  type BehaviourOptions,
  type BehaviourResult,
  type Check,
  type Refusal,
  type RunWith,
  type Tenants,
} from './bench.ts';
import type { WritePrivilege } from './rows.ts';

const MALFORMED = 'not-a-uuid';

interface Statement {
  sql: string;
  check: 'foreign-select' | 'foreign-update' | 'foreign-delete';
  needs?: WritePrivilege;
  /**
   * How PostgreSQL refuses it where the policy works, whoever runs it, if it does not just reach
   * fewer rows. A MERGE that reads no column is not held to the SELECT policy, meets the rows of
   * the other tenants and stops at the first: nothing changes, but that there are rows shows.
   */
  clean?: Refusal;
}

/** Aimed at one row by its key: another tenant's must not be reached, the own one must. */
const AIMED: readonly Statement[] = [
  { check: 'foreign-select', sql: 'SELECT * FROM $table WHERE $where' },
  {
    check: 'foreign-select',
    sql: 'SELECT * FROM $table WHERE $where FOR UPDATE',
    needs: 'UPDATE',
  },
  {
    check: 'foreign-select',
    sql: `SELECT t.* FROM (SELECT count(*) AS own_rows FROM $table) AS own
          JOIN $table AS t ON own.own_rows > 0 AND $where`,
  },
  { check: 'foreign-select', sql: 'SELECT 1 WHERE EXISTS (SELECT FROM $table WHERE $where)' },
  {
    check: 'foreign-select',
    sql: 'SELECT count(*) FROM $table WHERE $where HAVING count(*) > 0',
  },
  { check: 'foreign-update', sql: 'UPDATE $table SET $set WHERE $where', needs: 'UPDATE' },
  {
    check: 'foreign-update',
    sql: 'UPDATE $table SET $set WHERE $where RETURNING *',
    needs: 'UPDATE',
  },
  {
    check: 'foreign-update',
    sql: `WITH changed AS (UPDATE $table SET $set WHERE $where RETURNING *) SELECT * FROM changed`,
    needs: 'UPDATE',
  },
  { check: 'foreign-delete', sql: 'DELETE FROM $table WHERE $where', needs: 'DELETE' },
  { check: 'foreign-delete', sql: 'DELETE FROM $table WHERE $where RETURNING *', needs: 'DELETE' },
  {
    check: 'foreign-delete',
    sql: `WITH gone AS (DELETE FROM $table WHERE $where RETURNING *) SELECT * FROM gone`,
    needs: 'DELETE',
  },
  {
    check: 'foreign-update',
    sql: 'MERGE INTO $table USING (SELECT 1) AS one ON $where WHEN MATCHED THEN UPDATE SET $set',
    needs: 'UPDATE',
  },
  {
    check: 'foreign-delete',
    sql: 'MERGE INTO $table USING (SELECT 1) AS one ON $where WHEN MATCHED THEN DELETE',
    needs: 'DELETE',
  },
];

/**
 * With no condition at all. Not the same as the aimed ones: a condition reads a column, which
 * applies the SELECT policy as well, and that would hide an UPDATE or DELETE policy that is open.
 */
const UNAIMED: readonly Statement[] = [
  { check: 'foreign-select', sql: 'SELECT * FROM $table' },
  { check: 'foreign-select', sql: 'SELECT * FROM $table FOR UPDATE', needs: 'UPDATE' },
  {
    // As many rows as it counts, like the others.
    check: 'foreign-select',
    sql: 'SELECT pg_catalog.generate_series(1, (SELECT count(*) FROM $table))',
  },
  { check: 'foreign-select', sql: 'COPY $table TO STDOUT' },
  { check: 'foreign-update', sql: 'UPDATE $table SET $set', needs: 'UPDATE' },
  { check: 'foreign-delete', sql: 'DELETE FROM $table', needs: 'DELETE' },
  {
    check: 'foreign-update',
    sql: 'MERGE INTO $table USING (SELECT 1) AS one ON true WHEN MATCHED THEN UPDATE SET $set',
    needs: 'UPDATE',
    clean: 'target',
  },
  {
    check: 'foreign-delete',
    sql: 'MERGE INTO $table USING (SELECT 1) AS one ON true WHEN MATCHED THEN DELETE',
    needs: 'DELETE',
    clean: 'target',
  },
];

const INSERTS = [
  INSERT,
  `${INSERT} RETURNING *`,
  `${INSERT} ON CONFLICT DO NOTHING`,
  `WITH added AS (${INSERT} RETURNING *) SELECT * FROM added`,
  `MERGE INTO $table USING (SELECT 1) AS one ON false
   WHEN NOT MATCHED THEN INSERT ($columns) VALUES ($values)`,
];
/** On a row that exists. */
const UPSERT = `${INSERT} ON CONFLICT ($key) DO UPDATE SET $set`;
const COPY_FROM = 'COPY $table FROM STDIN';

/**
 * An own row given to another tenant. With a condition PostgreSQL also holds the new row against
 * the SELECT policy, which hides a missing WITH CHECK; without one only WITH CHECK is left.
 */
const MOVES = [
  'UPDATE $table SET tenant_id = $tenant WHERE $where',
  'UPDATE $table SET tenant_id = $tenant',
];

/** Every statement aimed at another tenant's rows, for the test that none of them is blind. */
export const STATEMENTS: readonly string[] = [
  ...[...AIMED, ...UNAIMED].map(({ sql }) => sql),
  ...[...INSERTS, UPSERT, COPY_FROM, ...MOVES],
].map(oneLine);

/** Tenant `a`, which has rows in every table, against tenant `b`. */
async function attack(bench: Bench, { runAs, runWith }: BehaviourOptions, [a, b]: Tenants) {
  /** A statement on the own row must reach it, and nothing of the other tenant. */
  const own = async (sql: string, row: () => ReturnType<Bench['seed']>, expected: 1 | 'denied') => {
    const used = await row();
    const outcome = await bench.unchanged('side-effect', sql, b, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, a, used)))),
    );
    bench.judge('own-row', sql, outcome, [expected]);
  };

  for (const { check, sql, needs } of AIMED) {
    const foreign = await bench.seed(b);
    const outcome = await bench.unchanged(check, sql, b, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, a, foreign)))),
    );
    // A missing privilege keeps the row safe too; whether it should be missing, the own row shows.
    bench.judge(check, sql, outcome, [bench.expected(needs, 0), 'denied']);
    await own(sql, () => bench.seed(a), bench.expected(needs, 1));
  }

  for (const { check, sql, needs, clean } of UNAIMED) {
    await bench.seed(b);
    const row = await bench.seed(a);
    const { rows } = await runAs(a, (tx) => tx.query(`SELECT tenant_id FROM ${bench.table.sql}`));
    const visible = rows.filter((found) => found['tenant_id'] === a).length;
    if (visible === 0) bench.add('own-visible', 'the tenant sees none of its own rows');
    const run: RunWith | typeof runAs = sql.startsWith('COPY') ? runWith : runAs;
    const outcome = await bench.unchanged(check, sql, b, () =>
      outcomeOf(run(a, (tx) => tx.query(...bench.render(sql, a, row)))),
    );
    // Exactly the own rows: more are someone else's, fewer prove less than they seem to.
    bench.judge(check, sql, outcome, [bench.expected(needs, clean ?? visible), 'denied']);
    // Other tables' policies may depend on this tenant having a row here.
    await bench.seed(a);
  }

  for (const sql of INSERTS) {
    const foreign = await bench.prepare(b);
    const outcome = await bench.unchanged('foreign-insert', sql, b, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, b, foreign)))),
    );
    bench.judge('foreign-insert', sql, outcome, ['rls']);
    await own(sql, () => bench.prepare(a), 1);
  }
  const existing = await bench.seed(b);
  const upsert = await bench.unchanged('foreign-insert', UPSERT, b, () =>
    outcomeOf(runAs(a, (tx) => tx.query(...bench.render(UPSERT, b, existing)))),
  );
  bench.judge('foreign-insert', UPSERT, upsert, ['rls', 'denied']);
  await own(UPSERT, () => bench.seed(a), bench.expected('UPDATE', 1));
  // No tenant can do this at all, so there is no own row to show for it.
  const copyFrom = await outcomeOf(
    runWith(a, (tx) => tx.query(`COPY ${bench.table.sql} FROM STDIN`)),
  );
  bench.judge('foreign-insert', COPY_FROM, copyFrom, ['copy-refused']);

  for (const sql of MOVES) {
    const row = await bench.seed(a);
    const outcome = await bench.unchanged('tenant-move', sql, b, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, b, row)))),
    );
    // A grant that leaves tenant_id out refuses it as well.
    bench.judge('tenant-move', sql, outcome, ['rls', 'denied']);
    await bench.seed(a);
  }

  // The values of another tenant's row are free: an error would tell that they are in use.
  const taken = await bench.seed(b);
  const same = await outcomeOf(runAs(a, (tx) => tx.query(...bench.render(INSERT, a, taken))));
  bench.judge('shared-key', `${INSERT} with the values of another tenant's row`, same, [1]);
}

/** The table without a usable context. The rows of both tenants are someone else's. */
async function withoutTenant(bench: Bench, { runWith, runUnset, tenants }: BehaviourOptions) {
  const [, b] = tenants;
  const setting = `SELECT current_setting('app.tenant_id', true) AS value`;
  const { rows: fresh } = await runWith(null, (tx) => tx.query(setting));
  if (fresh[0]?.['value'] !== null) throw new Error('runWith(null) did not give a new session');
  const { rows: used } = await runUnset((tx) => tx.query(setting));
  if (!['', null].includes(used[0]?.['value'] as string | null)) {
    throw new Error('runUnset has a context');
  }

  const noContext = (check: Check) => check.replace('foreign', 'no-context') as Check;
  const stranger = randomUUID();
  const contexts: { name: string; run: typeof runUnset; as: (check: Check) => Check }[] = [
    { name: 'a tenant without rows', run: (work) => runWith(stranger, work), as: (c) => c },
    { name: 'no context', run: (work) => runWith(null, work), as: noContext },
    { name: 'no context on a used connection', run: runUnset, as: noContext },
    { name: 'an empty context', run: (work) => runWith('', work), as: () => 'bad-context' },
    {
      name: 'a malformed context',
      run: (work) => runWith(MALFORMED, work),
      as: () => 'bad-context',
    },
  ];
  for (const { name, run, as } of contexts) {
    const malformed = name === 'a malformed context';
    for (const { check, sql, needs, clean } of UNAIMED) {
      const foreign = await bench.seed(b);
      const outcome = await bench.unchanged(as(check), `${name}: ${sql}`, b, () =>
        outcomeOf(run((tx) => tx.query(...bench.render(sql, b, foreign)))),
      );
      const accepted = bench.expected(needs, malformed ? 'malformed' : (clean ?? 0));
      bench.judge(as(check), `${name}: ${sql}`, outcome, [accepted, 'denied']);
      const secrets = bench.table.key.map((column) => String(foreign.values[column]));
      if ('refused' in outcome && secrets.some((s) => s.length >= 8 && outcome.text.includes(s))) {
        bench.add(as(check), `${name}: ${sql}: the error names another tenant's row`);
      }
    }
    for (const sql of INSERTS) {
      const row = await bench.prepare(b);
      const inserted = await outcomeOf(run((tx) => tx.query(...bench.render(sql, b, row))));
      const refusal = malformed ? 'malformed' : 'rls';
      bench.judge(as('foreign-insert'), `${name}: ${sql}`, inserted, [refusal]);
    }
  }
}

/** What `app_runtime` can do to another tenant's rows, and to its own. */
export const runPolicyBehaviour = (options: BehaviourOptions): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runWith, tenants } = options;
    const [a, b] = tenants;
    if (!(await ownVisible(bench, runAs, tenants))) return;
    await attack(bench, options, [a, b]);
    await attack(bench, options, [b, a]);
    await withoutTenant(bench, options);
    // Row-level security does not apply to it: only the missing privilege protects the rows.
    // Last, because where it works it takes them all.
    const truncated = await outcomeOf(runWith(a, (tx) => tx.query(`TRUNCATE ${bench.table.sql}`)));
    bench.judge('truncate', 'TRUNCATE $table', truncated, ['denied']);
  });

/**
 * The roles that must reach no row whatever the context: `app_owner`, whom only
 * `FORCE ROW LEVEL SECURITY` holds back, and `app_auth`, which has no privilege on tenant tables.
 */
export const runRoleBehaviour = (
  options: BehaviourOptions & { role: 'app_owner' | 'app_auth'; runRole: RunWith },
): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runRole, role, tenants } = options;
    if (!(await ownVisible(bench, runAs, tenants))) return;
    const [a] = tenants;
    const auth = role === 'app_auth';
    const check = auth ? 'auth-access' : 'owner-access';
    const statements: readonly (readonly [string, Refusal | 0])[] = [
      ...[...AIMED, ...UNAIMED].map(({ sql, clean }) => [sql, clean ?? 0] as const),
      ...MOVES.map((sql) => [sql, 0] as const),
      ...[...INSERTS, UPSERT].map((sql) => [sql, 'rls'] as const),
      [COPY_FROM, 'copy-refused'],
      // An owner may always truncate its table; no application code runs as one.
      ...(auth ? [['TRUNCATE $table', 'denied'] as const] : []),
    ];
    for (const [sql, refusal] of statements) {
      const row = await bench.seed(a);
      // An insert needs a new key: the refusal must not come from the unique index.
      const used = INSERTS.includes(sql) ? await bench.prepare(a) : row;
      const outcome = await bench.unchanged(check, sql, a, () =>
        outcomeOf(runRole(a, (tx) => tx.query(...bench.render(sql, a, used)))),
      );
      bench.judge(check, sql, outcome, [auth ? 'denied' : refusal]);
    }
  });
