/**
 * The behaviour leak gate: real statements as the application roles, against rows of another
 * tenant. The catalog gate (catalog.ts) judges how isolation is declared, this one whether it
 * works. No statement here carries a tenant condition of its own, so only row-level security can
 * keep the rows apart, and every statement is also shown to reach the tenant's OWN rows: a suite
 * that passes because nothing is visible proves nothing.
 *
 * Foreign keys are not enforced meanwhile, except in the part about them: their errors would hide
 * what a statement without a condition reaches.
 */
import { randomUUID } from 'node:crypto';
import {
  Bench,
  eachTable,
  INSERT,
  oneLine,
  outcomeOf,
  ownVisible,
  quote,
  SetupError,
  tableName,
  tableSql,
  type BehaviourOptions,
  type BehaviourResult,
  type Check,
  type Refusal,
  type Row,
  type RunWith,
  type Tenants,
} from './bench.ts';
import { rowFactories, type WritePrivilege } from './rows.ts';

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
/**
 * With the columns of the row, which the role may write: a table where it may insert only some
 * columns would otherwise be refused for the others, before row-level security is asked.
 */
const COPY_FROM = 'COPY $table ($columns) FROM STDIN';

/**
 * An own row given to another tenant. With a condition PostgreSQL also holds the new row against
 * the SELECT policy, which hides a missing WITH CHECK; without one only WITH CHECK is left.
 */
const MOVES = [
  'UPDATE $table SET $owner = $tenant WHERE $where',
  'UPDATE $table SET $owner = $tenant',
];

/** Every statement aimed at another tenant's rows, for the test that none of them is blind. */
export const STATEMENTS: readonly string[] = [
  ...[...AIMED, ...UNAIMED].map(({ sql }) => sql),
  ...[...INSERTS, UPSERT, COPY_FROM, ...MOVES],
].map(oneLine);

/** Tenant `a`, which has rows in every table, against tenant `b`. */
async function attack(bench: Bench, { runAs, runWith, tenants }: BehaviourOptions, pair: Tenants) {
  const [a, b] = pair;
  bench.side = a === tenants[0] ? 'A' : 'B';
  /** A statement on the own row must reach it, and nothing of the other tenant. */
  const own = async (sql: string, row: () => ReturnType<Bench['seed']>, expected: 1 | 'denied') => {
    const used = await row();
    // Last, so that a trigger of the own row's INSERT has not yet changed it.
    await bench.seed(b);
    const outcome = await bench.unchanged('side-effect', sql, b, () =>
      outcomeOf(runAs(used.owner, (tx) => tx.query(...bench.render(sql, used.owner, used)))),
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
    const row = await bench.seed(a);
    await bench.seed(b);
    const { sql: table, tenant } = bench.table;
    const { rows } = await runAs(a, (tx) => tx.query(`SELECT ${quote(tenant)} FROM ${table}`));
    const visible = rows.filter((found) => found[tenant] === a).length;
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
    const foreign = await bench.prepare(bench.newcomer(b));
    const outcome = await bench.unchanged('foreign-insert', sql, foreign.owner, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, foreign.owner, foreign)))),
    );
    bench.judge('foreign-insert', sql, outcome, [bench.expected('INSERT', 'rls')]);
    await own(sql, () => bench.prepare(bench.newcomer(a)), bench.expected('INSERT', 1));
  }
  const existing = await bench.seed(b);
  const upsert = await bench.unchanged('foreign-insert', UPSERT, b, () =>
    outcomeOf(runAs(a, (tx) => tx.query(...bench.render(UPSERT, b, existing)))),
  );
  bench.judge('foreign-insert', UPSERT, upsert, ['rls', 'denied']);
  await own(UPSERT, () => bench.seed(a), bench.expected('INSERT', bench.expected('UPDATE', 1)));
  // No tenant can do this at all, so there is no own row to show for it.
  const copied = await bench.prepare(bench.newcomer(a));
  const copyFrom = await outcomeOf(
    runWith(a, (tx) => tx.query(...bench.render(COPY_FROM, a, copied))),
  );
  bench.judge('foreign-insert', COPY_FROM, copyFrom, [bench.expected('INSERT', 'copy-refused')]);

  for (const sql of MOVES) {
    const row = await bench.seed(a);
    const target = bench.newcomer(b);
    const outcome = await bench.unchanged('tenant-move', sql, target, () =>
      outcomeOf(runAs(a, (tx) => tx.query(...bench.render(sql, target, row)))),
    );
    // A grant that leaves the column out refuses it as well, where the factory says so.
    bench.judge('tenant-move', sql, outcome, [bench.expected('MOVE', 'rls')]);
    await bench.seed(a);
  }

  // The values of another tenant's row are free: an error would tell that they are in use. Except
  // where a value is unique across tenants on purpose, and there nothing else may be.
  const { acrossTenants = [] } = bench.table.factory;
  const insertAs = (tenant: string, row: Row) =>
    outcomeOf(bench.writer(tenant, (tx) => tx.query(...bench.render(INSERT, tenant, row))));
  const taken = await bench.seed(bench.newcomer(b));
  const what = `${INSERT} with the values of another tenant's row`;
  const same = await insertAs(bench.newcomer(a), taken);
  bench.judge('shared-key', what, same, [acrossTenants.length > 0 ? 'duplicate' : 1]);
  if (acrossTenants.length === 0) return;
  const next = await bench.prepare(bench.newcomer(a));
  const fresh = Object.fromEntries(acrossTenants.map((c) => [c, next.values[c]]));
  const others = { ...taken, values: { ...taken.values, ...fresh } };
  const free = await insertAs(bench.newcomer(a), others);
  bench.judge('shared-key', `${what}, but for ${acrossTenants.join(', ')}`, free, [1]);
  for (const column of acrossTenants) {
    const row = await bench.prepare(bench.newcomer(a));
    const one = { ...row, values: { ...row.values, [column]: taken.values[column] } };
    const refused = await insertAs(row.owner, one);
    bench.judge('shared-key', `${what} in ${column} alone`, refused, ['duplicate']);
  }
}

interface Reference {
  name: string;
  schema: string;
  table: string;
  /** Beside `tenant_id`, pair by pair. */
  columns: string[];
  targets: string[];
  /** `c` for CASCADE. */
  onDelete: string;
  onUpdate: string;
  /** Holds the reference in some states of the row only: see `REFERENCES`. */
  unbound: boolean;
  /** Columns beside the id in which a NULL switches the key off, with no other key to cover it. */
  loose: string[];
}

/**
 * A *state pair* of a key is a generated boolean on both sides: a state that the row must be in. It
 * names no row and no statement can give it a value, so it is left out of the probe, but only where
 * a second key to the same table, without any generated column, covers the rest of this one: that
 * key holds the reference in every state. Without it the key is `unbound`, which is a finding.
 *
 * A key is not checked at all while one of its columns is NULL (MATCH SIMPLE). The column paired
 * with the target's `id` may be, a row without it refers to nothing. Any other column is `loose`,
 * and no key holds the reference through it, unless it is NOT NULL or a CHECK ties it to the id:
 * `(id IS NULL) = (column IS NULL)`. In a key without a target `id` the first column stands for it:
 * it may be NULL only where no other column is left set beside it, so alone or with all tied to it.
 */
const REFERENCES = `
WITH pairs AS (
  SELECT k.oid, k.conname, k.conrelid, k.confrelid, k.confdeltype, k.confupdtype, u.position,
         s.attname::text AS source, t.attname::text AS target,
         NOT s.attnotnull AND k.confmatchtype <> 'f' AS nullable,
         s.attgenerated <> '' OR t.attgenerated <> '' AS generated,
         s.attgenerated <> '' AND t.attgenerated <> '' AND s.atttypid = 'boolean'::regtype AS state
  FROM pg_catalog.pg_constraint k
  CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS u(source, target, position)
  JOIN pg_catalog.pg_attribute s ON s.attrelid = k.conrelid AND s.attnum = u.source
  JOIN pg_catalog.pg_attribute t ON t.attrelid = k.confrelid AND t.attnum = u.target
  WHERE k.contype = 'f' AND k.conrelid = $1::regclass
),
anchored AS (
  SELECT *,
         first_value(source) OVER (
           key ORDER BY source = 'tenant_id', target <> 'id', position) AS anchor,
         bool_or(target = 'id' AND source <> 'tenant_id') OVER key AS by_id
  FROM pairs
  WINDOW key AS (PARTITION BY oid)
),
judged AS (
  SELECT a.*, a.nullable AND a.source <> 'tenant_id' AND NOT a.state
           AND CASE
             WHEN a.source <> a.anchor THEN NOT a.tied
             -- Without an id, a NULL here leaves the other columns unchecked unless they go with it.
             ELSE NOT a.by_id AND bool_or(
               a.source <> a.anchor AND a.source <> 'tenant_id' AND NOT a.state AND NOT a.tied
             ) OVER key
           END AS loose
  FROM (
    SELECT p.*, EXISTS (
      SELECT FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = p.conrelid AND c.contype = 'c' AND c.convalidated
        AND pg_catalog.pg_get_expr(c.conbin, c.conrelid) IN (
          pg_catalog.format('((%I IS NULL) = (%I IS NULL))', p.anchor, p.source),
          pg_catalog.format('((%I IS NULL) = (%I IS NULL))', p.source, p.anchor))
    ) AS tied
    FROM anchored p
  ) a
  WINDOW key AS (PARTITION BY a.oid)
),
keys AS (
  SELECT oid, conname, confrelid, confdeltype, confupdtype,
         bool_or(state) AS stateful,
         bool_or(generated) AS generated,
         coalesce(array_agg(source || '>' || target) FILTER (WHERE NOT state), '{}') AS rest,
         -- What another key has to hold in this one's place.
         coalesce(array_agg(source || '>' || target) FILTER (
           WHERE NOT state AND (NOT by_id OR source IN ('tenant_id', anchor))), '{}') AS reference,
         coalesce(array_agg(source ORDER BY position) FILTER (WHERE loose), '{}') AS loose,
         coalesce(array_agg(source ORDER BY position)
           FILTER (WHERE NOT state AND source <> 'tenant_id'), '{}') AS columns,
         coalesce(array_agg(target ORDER BY position)
           FILTER (WHERE NOT state AND source <> 'tenant_id'), '{}') AS targets
  FROM judged GROUP BY oid, conname, confrelid, confdeltype, confupdtype
),
holding AS (
  SELECT confrelid, rest FROM keys WHERE NOT generated AND cardinality(loose) = 0
)
SELECT k.conname::text AS name, n.nspname::text AS schema, c.relname::text AS table,
       k.columns, k.targets, k.confdeltype::text AS "onDelete", k.confupdtype::text AS "onUpdate",
       k.stateful AND NOT EXISTS (
         SELECT FROM holding plain
         WHERE plain.confrelid = k.confrelid AND plain.rest @> k.rest
       ) AS unbound,
       CASE WHEN NOT k.stateful AND NOT EXISTS (
         SELECT FROM holding plain
         WHERE plain.confrelid = k.confrelid AND plain.rest @> k.reference
       ) THEN k.loose ELSE '{}' END AS loose
FROM keys k
JOIN pg_catalog.pg_class c ON c.oid = k.confrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE cardinality(k.columns) > 0
ORDER BY 1`;

/**
 * With foreign keys enforced: tenant `b` cannot refer to a row of `a`, and what `a` does to its
 * own parent row changes nothing of `b` and leaves `a`'s own row with `a`. The actions of a
 * foreign key run without row-level security.
 */
async function references(bench: Bench, options: BehaviourOptions, [a, b]: Tenants) {
  const { runAs, tables, tenants, factories = rowFactories } = options;
  bench.side = a === tenants[0] ? 'A' : 'B';
  const { rows } = await runAs(a, (tx) => tx.query(REFERENCES, [bench.table.sql]));
  for (const key of rows as unknown as Reference[]) {
    // A row of a global table is anyone's to refer to.
    const parent = tables.find((ref) => ref.schema === key.schema && ref.name === key.table);
    const parentFactory = parent && factories.get(tableName(parent));
    if (!parent || !parentFactory) continue;
    const add = (detail: string) => {
      bench.add('foreign-reference', `${key.name}: ${detail}`);
    };
    if (key.unbound) {
      add(
        `a row in another state may point anywhere: add a key without a generated column on ` +
          `(tenant_id, ${key.columns.join(', ')})`,
      );
      continue;
    }
    if (key.loose.length > 0) {
      add(
        `a NULL in ${key.loose.join(', ')} switches the key off: make it NOT NULL, or tie it ` +
          `to the id with CHECK ((id IS NULL) = (column IS NULL))`,
      );
    }
    for (const command of ['UPDATE', 'DELETE'] as const) {
      const own = await bench.seed(a);
      const taken = key.columns.map((column) => own.values[column]);
      if (taken.some((value) => value === undefined || value === null)) {
        throw new SetupError(`the row factory leaves the reference ${key.name} empty`);
      }
      const crossing = await bench.prepare(b);
      const values = {
        ...crossing.values,
        ...Object.fromEntries(key.columns.map((column, i) => [column, taken[i]])),
      };
      const sql = `${INSERT} with ${key.name} pointing at another tenant's row`;
      const referred = await outcomeOf(
        bench.writer(b, (tx) => tx.query(...bench.render(INSERT, b, { ...crossing, values }))),
      );
      bench.judge('foreign-reference', sql, referred, ['reference']);

      const where = (first: number) =>
        key.targets.map((column, i) => `${quote(column)} = $${String(first + i)}`);
      const statement =
        command === 'DELETE'
          ? `DELETE FROM ${tableSql(parent)} WHERE ${where(1).join(' AND ')}`
          : `UPDATE ${tableSql(parent)} SET ${where(taken.length + 1).join(', ')}
             WHERE ${where(1).join(' AND ')}`;
      const what = `${command} of the row that ${key.name} refers to`;
      const next =
        command === 'DELETE'
          ? []
          : await runAs(a, async (tx) => {
              const { values: fresh } = await parentFactory.row(tx, a, options.auth);
              return key.targets.map((column) => fresh[column]);
            });
      const outcome = await bench.unchanged('foreign-reference', what, b, () =>
        outcomeOf(runAs(a, (tx) => tx.query(statement, [...taken, ...next]))),
      );
      bench.judge('foreign-reference', what, outcome, [1, 'reference', 'denied']);
      const { rows: left } = await runAs(a, (tx) =>
        tx.query(...bench.render('SELECT 1 FROM $table WHERE $where', a, own)),
      );
      const action = command === 'DELETE' ? key.onDelete : key.onUpdate;
      if (left.length !== 1 && action !== 'c') add(`${what} took the own row from the tenant`);
    }
  }
}

/** The table without a usable context. The rows of both tenants are someone else's. */
async function withoutTenant(bench: Bench, options: BehaviourOptions) {
  const { runAs, runWith, runUnset, tenants } = options;
  const [, b] = tenants;
  const setting = `SELECT current_setting('app.tenant_id', true) AS value`;
  const { rows: fresh } = await runWith(null, (tx) => tx.query(setting));
  if (fresh[0]?.['value'] !== null) throw new Error('runWith(null) did not give a new session');
  const { rows: used } = await runUnset((tx) => tx.query(setting));
  if (!['', null].includes(used[0]?.['value'] as string | null)) {
    throw new Error('runUnset has a context');
  }

  bench.side = undefined;
  const noContext = (check: Check) => check.replace('foreign', 'no-context') as Check;
  const stranger = randomUUID();
  const contexts: {
    name: string;
    run: typeof runUnset;
    /** For COPY, which `runAs` need not support. */
    copy?: typeof runUnset;
    as: (check: Check) => Check;
  }[] = [
    {
      name: 'a tenant without rows',
      run: (work) => runAs(stranger, work),
      copy: (work) => runWith(stranger, work),
      as: (c) => c,
    },
    { name: 'no context', run: (work) => runWith(null, work), as: noContext },
    { name: 'no context on a used connection', run: runUnset, as: noContext },
    { name: 'an empty context', run: (work) => runWith('', work), as: () => 'bad-context' },
    {
      name: 'a malformed context',
      run: (work) => runWith(MALFORMED, work),
      as: () => 'bad-context',
    },
  ];
  for (const { name, run, copy = run, as } of contexts) {
    const malformed = name === 'a malformed context';
    for (const { check, sql, needs, clean } of UNAIMED) {
      const foreign = await bench.seed(b);
      const outcome = await bench.unchanged(as(check), `${name}: ${sql}`, b, () =>
        outcomeOf(
          (sql.startsWith('COPY') ? copy : run)((tx) => tx.query(...bench.render(sql, b, foreign))),
        ),
      );
      // Refused either way: which comes first, the privilege or the setting, is the planner's.
      const accepted = malformed ? 'malformed' : bench.expected(needs, clean ?? 0);
      bench.judge(as(check), `${name}: ${sql}`, outcome, [accepted, 'denied']);
      const { key } = bench.table;
      const secrets = key.length === 0 ? [b] : key.map((column) => String(foreign.values[column]));
      if ('refused' in outcome && secrets.some((s) => s.length >= 8 && outcome.text.includes(s))) {
        bench.add(as(check), `${name}: ${sql}: the error names another tenant's row`);
      }
    }
    for (const sql of INSERTS) {
      const row = await bench.prepare(bench.newcomer(b));
      const inserted = await outcomeOf(run((tx) => tx.query(...bench.render(sql, row.owner, row))));
      const refusal = bench.expected('INSERT', malformed ? 'malformed' : 'rls');
      bench.judge(as('foreign-insert'), `${name}: ${sql}`, inserted, [refusal]);
    }
  }
}

/**
 * Where the factory says that the application may not insert: of no column either. The statements
 * of the suite name every column of a row, so a grant of some would read as none.
 */
async function noColumnInsert(bench: Bench, { runAs, tenants }: BehaviourOptions) {
  if (bench.expected('INSERT', false) !== 'denied') return;
  const { rows } = await runAs(tenants[0], (tx) =>
    tx.query(`SELECT pg_catalog.has_any_column_privilege($1, 'INSERT') AS held`, [bench.table.sql]),
  );
  if (rows[0]?.['held'] !== false) {
    bench.add('own-row', 'INSERT is denied by the factory, and a column of the table may be');
  }
}

/** What `app_runtime` can do to another tenant's rows, and to its own. */
export const runPolicyBehaviour = (options: BehaviourOptions): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runWith, tenants } = options;
    const [a, b] = tenants;
    await noColumnInsert(bench, options);
    if (!(await ownVisible(bench, runAs, tenants))) return;
    await attack(bench, options, [a, b]);
    await attack(bench, options, [b, a]);
    await withoutTenant(bench, options);
    await options.enforceForeignKeys(true);
    try {
      await references(bench, options, [a, b]);
      await references(bench, options, [b, a]);
    } finally {
      await options.enforceForeignKeys(false);
    }
    // Row-level security does not apply to it: only the missing privilege protects the rows.
    // Last, because where it works it takes them all.
    bench.side = 'A';
    const truncated = await outcomeOf(runWith(a, (tx) => tx.query(`TRUNCATE ${bench.table.sql}`)));
    bench.judge('truncate', 'TRUNCATE $table', truncated, ['denied']);
  });

/**
 * The roles that must reach no row whatever the tenant: `app_owner`, whom only
 * `FORCE ROW LEVEL SECURITY` holds back, and `app_auth`, which has no privilege on tenant tables.
 * Where the allowlist lets it read one, it still finds nothing without a person (shared.ts has
 * the rest) and may write nothing.
 */
export const runRoleBehaviour = (
  options: BehaviourOptions & { role: 'app_owner' | 'app_auth'; runRole: RunWith },
): Promise<BehaviourResult> =>
  eachTable(options, async (bench) => {
    const { runAs, runRole, role, tenants } = options;
    if (!(await ownVisible(bench, runAs, tenants))) return;
    const [a] = tenants;
    bench.side = 'A';
    const auth = role === 'app_auth';
    const check = auth ? 'auth-access' : 'owner-access';
    const reads = [...AIMED, ...UNAIMED].filter((s) => s.check === 'foreign-select' && !s.needs);
    const readable = new Set(bench.table.auth.length > 0 ? reads.map(({ sql }) => sql) : []);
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
      const used = INSERTS.includes(sql) ? await bench.prepare(bench.newcomer(a)) : row;
      const { owner } = used;
      const outcome = await bench.unchanged(check, sql, owner, () =>
        outcomeOf(runRole(owner, (tx) => tx.query(...bench.render(sql, owner, used)))),
      );
      // Some columns of a table are not all of it: `SELECT *` may be refused as well.
      const accepted = readable.has(sql) ? ([0, 'denied'] as const) : (['denied'] as const);
      bench.judge(check, sql, outcome, auth ? accepted : [refusal]);
    }
  });
