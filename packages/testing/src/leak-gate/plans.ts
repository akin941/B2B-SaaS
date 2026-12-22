/**
 * Whether row-level security costs an index: the plan of the canonical queries must find the rows
 * through an index that starts with `tenant_id`, with the policy's own condition as its index
 * condition. Only the shape of the plan counts; there is no time limit.
 */
import type { TableRef } from './catalog.ts';
import { quote, tableSql } from './behaviour.ts';
import type { Tx } from './rows.ts';

const PAGE = 50;

export interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  'Index Cond'?: string;
  Plans?: PlanNode[];
  [property: string]: unknown;
}

export interface PlanResult {
  query: 'lookup' | 'list';
  plan: PlanNode;
  /** Why the plan is not acceptable, or nothing. */
  problem?: string;
}

const flatten = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(flatten)];

/** `tenantIndexes`: the names of the table's indexes that start with `tenant_id`. */
export function planProblem(plan: PlanNode, tenantIndexes: readonly string[]): string | undefined {
  const nodes = flatten(plan);
  if (nodes.some((node) => node['Node Type'].includes('Seq Scan'))) return 'sequential scan';
  const scans = nodes.filter((node) => node['Index Name'] !== undefined);
  if (scans.length === 0) return 'no index is used';
  for (const scan of scans) {
    const index = scan['Index Name'] ?? '';
    if (!tenantIndexes.includes(index)) return `index ${index} does not start with tenant_id`;
    if (!/\btenant_id = /.test(scan['Index Cond'] ?? '')) {
      return `the tenant condition is not an index condition of ${index}`;
    }
  }
  return undefined;
}

/**
 * Plans one lookup by key and one page of the tenant's list, as the role and with the context of
 * `tx`. `key` holds the primary key columns beside `tenant_id`, in order, with any values.
 */
export async function checkPlans(
  tx: Tx,
  table: TableRef,
  key: Readonly<Record<string, unknown>>,
): Promise<PlanResult[]> {
  const columns = Object.keys(key).map(quote);
  const { rows } = await tx.query(
    `SELECT c.relname::text AS name
     FROM pg_catalog.pg_index i
     JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
     WHERE i.indrelid = $1::pg_catalog.regclass AND a.attname = 'tenant_id'`,
    [tableSql(table)],
  );
  const tenantIndexes = rows.map((row) => String(row['name']));
  const from = `EXPLAIN (FORMAT JSON) SELECT * FROM ${tableSql(table)}`;
  const where = columns.map((column, i) => `${column} = $${String(i + 1)}`).join(' AND ');
  const queries = [
    ['lookup', `${from} WHERE ${where}`, Object.values(key)],
    ['list', `${from} ORDER BY ${columns.join(', ')} LIMIT ${String(PAGE)}`, []],
  ] as const;
  const results: PlanResult[] = [];
  for (const [query, sql, values] of queries) {
    const { rows: explained } = await tx.query(sql, [...values]);
    const [{ Plan: plan }] = explained[0]?.['QUERY PLAN'] as [{ Plan: PlanNode }];
    const problem = planProblem(plan, tenantIndexes);
    results.push({ query, plan, ...(problem !== undefined && { problem }) });
  }
  return results;
}
