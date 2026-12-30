/**
 * What the behaviour gate must have tried: every table of the catalogue, on every path, every kind
 * of statement, each way round. The gate records what it judges (`onProbe`) and compares the two,
 * so that a table, a path or a kind that drops out is red although every probe that is left passes.
 */
import type { Probe } from '../../src/leak-gate/bench.ts';
import type { Part } from './behaviour-database.ts';

/** How many statements of each kind were judged, by `path | table | part`. */
export type Probes = ReadonlyMap<string, Readonly<Record<string, number>>>;

export const cell = (path: string, table: string, part: Part): string =>
  `${path} | ${table} | ${part}`;

/**
 * Counts probes by the check that judges them, and for each of the two tenants on its own where
 * one of them attacks: `foreign-select A`. Of the indirect part only what it reads is counted,
 * one by one: which source, as whom, in what context. What it writes depends on the source.
 */
export function recorder() {
  const seen = new Map<string, Map<string, number>>();
  return {
    add(path: string, part: Part, { table, check, as, statement }: Probe): void {
      const read = part === 'indirect' && statement.endsWith(': read');
      if (part === 'indirect' && !read) return;
      const key = cell(path, table, part);
      const kinds = seen.get(key) ?? new Map<string, number>();
      seen.set(key, kinds);
      const kind = read ? statement : as ? `${check} ${as}` : check;
      // A read is made before and after the other tenant adds a row: one attempt, not two.
      kinds.set(kind, read ? 1 : (kinds.get(kind) ?? 0) + 1);
    },
    probes(): Probes {
      return new Map([...seen].map(([key, kinds]) => [key, Object.fromEntries(kinds)]));
    },
  };
}

/** Empty when the recorded probes are exactly those expected, and there are some. */
export function probeProblems(
  expected: Probes,
  recorded: Probes,
  /** By cell: the constant of the test that the number of a new table is written in. */
  unwritten: ReadonlyMap<string, string> = new Map(),
): string[] {
  const problems: string[] = [];
  if (expected.size === 0) problems.push('nothing is expected');
  if (recorded.size === 0) problems.push('nothing was tried');
  for (const [key, kinds] of expected) {
    const got = recorded.get(key);
    if (!got) {
      problems.push(`${key}: not tried at all`);
      continue;
    }
    for (const kind of new Set([...Object.keys(kinds), ...Object.keys(got)])) {
      const [want, found] = [kinds[kind] ?? 0, got[kind] ?? 0];
      if (want !== found) {
        const where = unwritten.get(key);
        const note = where === undefined ? '' : ` (write the number in ${where})`;
        problems.push(
          `${key}: ${kind}: ${String(found)} probe(s), expected ${String(want)}${note}`,
        );
      }
    }
  }
  for (const key of recorded.keys()) {
    if (!expected.has(key)) problems.push(`${key}: tried and not expected`);
  }
  return problems;
}
