/**
 * Ways to rows that do not name the table: functions and relations that run with their owner's
 * rights. Whatever an application role can execute, read or write is taken from the catalog and
 * tried: as a tenant without rows, without a context, and as a tenant that has rows.
 */
import { randomUUID } from 'node:crypto';
import { GLOBAL_RESULTS, TRIED_ELSEWHERE, type GlobalResult } from './allowlist.ts';
import {
  describeOutcome,
  eachTable,
  outcomeOf,
  ownVisible,
  quote,
  type BehaviourOptions,
  type BehaviourResult,
  type Bench,
  type Finding,
  type Row,
  type RunWith,
  type Tenants,
} from './bench.ts';

export interface IndirectOptions extends BehaviourOptions {
  /** Every application role, logged in as itself. */
  roles: readonly { role: string; runWith: RunWith }[];
  globalResults?: readonly GlobalResult[];
}

interface Source {
  name: string;
  /** A function that needs arguments cannot be called here. */
  callable: boolean;
  /** The query that shows its result, if the role may read it. */
  read: string | null;
  /** The columns the role may write, where the relation can be written at all. */
  update: string[];
  insert: string[];
  delete: boolean;
}

/**
 * As the role itself: the `SECURITY DEFINER` functions it can execute, and the views, materialized
 * views and foreign tables on which it holds any privilege. A trigger function cannot be called.
 * `pg_relation_is_updatable` answers with one bit per command: 4 UPDATE, 8 INSERT, 16 DELETE.
 */
export const SOURCES = `
SELECT format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS name,
       p.prokind = 'f' AND p.pronargs = p.pronargdefaults AS callable,
       format('SELECT o::text AS content FROM %I.%I() AS o', n.nspname, p.proname) AS read,
       '{}'::text[] AS update, '{}'::text[] AS insert, false AS delete
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
  AND has_schema_privilege(n.oid, 'USAGE') AND has_function_privilege(p.oid, 'EXECUTE')
UNION ALL
SELECT format('%I.%I', n.nspname, c.relname), true,
       'SELECT ROW(' || (
         SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum)
         FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0
           AND NOT a.attisdropped AND has_column_privilege(c.oid, a.attnum, 'SELECT')
       ) || ')::text AS content FROM ' || format('%I.%I', n.nspname, c.relname),
       ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND w.bits & 4 <> 0
               AND has_column_privilege(c.oid, a.attnum, 'UPDATE') ORDER BY a.attnum),
       ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND w.bits & 8 <> 0
               AND has_column_privilege(c.oid, a.attnum, 'INSERT') ORDER BY a.attnum),
       w.bits & 16 <> 0 AND has_table_privilege(c.oid, 'DELETE')
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL pg_relation_is_updatable(c.oid, true) AS w(bits)
WHERE c.relkind IN ('v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND has_schema_privilege(n.oid, 'USAGE')
  AND (has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE')
       OR has_table_privilege(c.oid, 'DELETE'))
ORDER BY 1`;

/** Nothing, zero and false tell nothing, alone or as the columns of a row. */
const tellsNothing = (content: string): boolean =>
  content.split(/[(),]/).every((part) => /^(0(\.0+)?|f|false)?$/.test(part));

/** One context in which a source is tried. */
interface Attempt {
  /** Role and context, for the finding. */
  who: string;
  run: BehaviourOptions['runUnset'];
  /** The context of a tenant that has rows of its own, which it may well see and change. */
  hasRows: boolean;
}

/** What would give a tenant's rows away: its id and their keys. */
const traces = (bench: Bench, tenantId: string, rows: readonly Row[]): string[] => [
  tenantId,
  ...rows.map((row) => row.owner),
  ...rows
    .flatMap((row) => bench.table.key.map((column) => String(row.values[column])))
    .filter((value) => value.length >= 8),
];

async function tryReading(
  bench: Bench,
  b: string,
  { name, read: sql }: Source & { read: string },
  { who, run, hasRows }: Attempt,
  declared: boolean,
): Promise<void> {
  const add = (what: string, kind?: Finding['kind']) => {
    bench.add('indirect-access', `${name} as ${who}: ${what}`, kind);
  };
  const read = async (): Promise<string[]> => {
    bench.probe('indirect-access', `${name} as ${who}: read`);
    let contents: string[] = [];
    const outcome = await bench.unchanged('indirect-access', name, b, () =>
      outcomeOf(
        run(async (tx) => {
          const result = await tx.query(sql);
          contents = result.rows.map((row) => (row['content'] as string | null) ?? '');
          return result;
        }),
      ),
    );
    if ('refused' in outcome && outcome.refused !== 'denied') {
      add(describeOutcome(outcome), 'unexpected-error');
    }
    return contents.sort();
  };
  const rows = [await bench.seed(b)];
  const before = await read();
  rows.push(await bench.seed(bench.newcomer(b)));
  const after = await read();
  const known = traces(bench, b, rows);
  if ([...before, ...after].some((text) => known.some((trace) => text.includes(trace)))) {
    add('shows a row of another tenant');
  }
  // One row is enough for LIMIT 1 or EXISTS to stay the same whatever is added.
  if (!hasRows && !declared && before.some((content) => !tellsNothing(content))) {
    add('shows something to a tenant without rows');
  }
  if (before.join('\n') !== after.join('\n')) add("changes with another tenant's rows");
}

async function tryWriting(
  bench: Bench,
  [a, b]: Tenants,
  source: Source,
  { who, run, hasRows }: Attempt,
): Promise<void> {
  const attempt = async (sql: string, values: unknown[], refusals: readonly string[]) => {
    const row = await bench.seed(b);
    const what = `${sql} as ${who}`;
    bench.probe('indirect-access', what);
    const outcome = await bench.unchanged('indirect-access', what, b, () =>
      outcomeOf(run((tx) => tx.query(sql, values))),
    );
    if ('refused' in outcome) {
      const known = traces(bench, b, [row]);
      // With rows of its own the tenant may run into any constraint on them.
      const own = hasRows && !known.some((trace) => outcome.text.includes(trace));
      if (own || refusals.includes(outcome.refused)) return;
    } else if (outcome.rows === 0 || (hasRows && !sql.startsWith('INSERT'))) return;
    const kind = 'refused' in outcome ? 'unexpected-error' : 'violation';
    bench.add('indirect-access', `${what}: ${describeOutcome(outcome)}`, kind);
  };
  for (const column of source.update) {
    await attempt(`UPDATE ${source.name} SET ${quote(column)} = NULL`, [], ['denied']);
  }
  const { tenant } = bench.table;
  if (source.update.includes(tenant)) {
    await attempt(`UPDATE ${source.name} SET ${quote(tenant)} = $1`, [b], ['denied', 'rls']);
  }
  if (source.delete) await attempt(`DELETE FROM ${source.name}`, [], ['denied']);
  if (await takesRowsOf(source, bench)) {
    const { values, owner } = await bench.prepare(bench.newcomer(b));
    const columns = Object.keys(values).filter((column) => source.insert.includes(column));
    const places = [tenant, ...columns].map((_, i) => `$${String(i + 1)}`).join(', ');
    await attempt(
      `INSERT INTO ${source.name} (${[tenant, ...columns].map(quote).join(', ')})
       VALUES (${places})`.replace(/\s+/g, ' '),
      [owner, ...columns.map((column) => values[column])],
      ['denied', 'rls'],
    );
  }
  await bench.seed(a);
}

/**
 * By its key columns; the tenant root has none beside `id`, which many a view has, so there every
 * column of a row counts.
 */
async function takesRowsOf(source: Source, bench: Bench): Promise<boolean> {
  const { tenant, key } = bench.table;
  const has = (columns: readonly string[]) => columns.every((c) => source.insert.includes(c));
  if (!has([tenant, ...key])) return false;
  if (key.length > 0) return true;
  const { values } = await bench.prepare(bench.newcomer(randomUUID()));
  return has(Object.keys(values));
}

export interface IndirectResult extends BehaviourResult {
  /** The sources that take inserted rows at all, and those found to take the rows of a table. */
  writable: string[];
  takes: string[];
}

/**
 * A function that needs arguments, and a relation that takes rows but not those of any table, are
 * findings: the task that adds one extends this suite.
 */
export async function runIndirectAccess(options: IndirectOptions): Promise<IndirectResult> {
  const { roles, runAs, tenants, only, globalResults = GLOBAL_RESULTS } = options;
  const [a, b] = tenants;
  const sources: { role: string; runWith: RunWith; source: Source }[] = [];
  for (const { role, runWith } of roles) {
    const { rows } = await runWith(a, (tx) => tx.query(SOURCES));
    for (const row of rows as unknown as Source[]) {
      if (row.callable || !TRIED_ELSEWHERE.some(({ object }) => object === row.name)) {
        sources.push({ role, runWith, source: row });
      }
    }
  }
  const tried = new Set<string>();

  const { checked, findings } = await eachTable(options, async (bench) => {
    if (!(await ownVisible(bench, runAs, tenants))) return;
    for (const { role, runWith, source } of sources) {
      if (!source.callable) {
        const why = `${source.name} as ${role}: needs arguments, extend the suite to call it`;
        bench.add('indirect-access', why);
        continue;
      }
      if (await takesRowsOf(source, bench)) tried.add(source.name);
      const stranger = randomUUID();
      const attempts: Attempt[] = [
        {
          who: `${role}, a tenant without rows`,
          run: (work) => runWith(stranger, work),
          hasRows: false,
        },
        { who: `${role}, no context`, run: (work) => runWith(null, work), hasRows: false },
        { who: `${role}, a tenant with rows`, run: (work) => runWith(a, work), hasRows: true },
      ];
      const declared = globalResults.some(({ object }) => object === source.name);
      for (const attempt of attempts) {
        const { read } = source;
        if (read !== null) await tryReading(bench, b, { ...source, read }, attempt, declared);
        await tryWriting(bench, tenants, source, attempt);
      }
    }
  });

  const add = (table: string, detail: string) => {
    findings.push({ check: 'indirect-access', table, kind: 'violation', detail });
  };
  for (const { object, reason } of globalResults) {
    if (reason.trim() === '') add(object, 'declared global without a reason');
    if (!sources.some(({ source }) => source.name === object))
      add(object, 'declared, but not there');
  }
  if (only === undefined) {
    for (const { source } of sources) {
      if (source.insert.length > 0 && !tried.has(source.name)) {
        add(source.name, 'takes rows of no known table: extend the suite to insert through it');
      }
    }
  }
  const writable = sources.filter(({ source }) => source.insert.length > 0);
  const names = [...new Set(writable.map(({ source }) => source.name))];
  return { checked, findings, writable: names, takes: [...tried] };
}
