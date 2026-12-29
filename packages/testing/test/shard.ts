/**
 * Which cases of the mutation suite this run takes: `LEAK_MUTATION_SHARD=i/n` takes the i-th of n
 * parts, one CI job each; unset takes everything. A case is dealt out by its key (table, group,
 * name), never by when it runs, and lands in exactly one part.
 *
 * The last test of the suite demands that every check was turned red by some break. So that it can
 * stand unchanged in one part, a few cases that together report every check are dealt to part 1,
 * with that test. They are chosen from what the cases expect; a choice that is not enough turns
 * part 1 red.
 */
export const SHARD_VARIABLE = 'LEAK_MUTATION_SHARD';

/**
 * The only n there is: `MUTATION_SHARDS` of scripts/ci/leak-shards.ts, which may not be imported
 * here nor import this. The completeness test fails when the two differ.
 */
export const MUTATION_PARTS = 4;

export interface Shard {
  index: number;
  of: number;
}

/**
 * `undefined`: the whole suite. Anything but unset or `i/n` with 1 <= i <= n is an error, and so
 * is another n than the one the shards are made with: a value set by hand takes no third.
 */
export function readShard(
  value = process.env[SHARD_VARIABLE],
  parts = MUTATION_PARTS,
): Shard | undefined {
  if (value === undefined) return undefined;
  const [, index, of] = /^([1-9]\d?)\/([1-9]\d?)$/.exec(value) ?? [];
  if (index === undefined || Number(of) !== parts || Number(index) > parts) {
    throw new Error(
      `${SHARD_VARIABLE} must be i/n with 1 <= i <= n and n = ${String(parts)}, ` +
        `not ${JSON.stringify(value)}`,
    );
  }
  return { index: Number(index), of: Number(of) };
}

export interface Unit {
  /** Unique, and the same in every run of the same code. */
  key: string;
  /** The checks the case expects to see reported. */
  checks: readonly string[];
}

/** The part, from 1 to `of`, of every key. */
export function deal(units: readonly Unit[], of: number): Map<string, number> {
  const sorted = [...units].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const parts = new Map<string, number>();
  const missing = new Set(sorted.flatMap((unit) => unit.checks));
  const gain = (unit: Unit) => new Set(unit.checks.filter((check) => missing.has(check))).size;
  // Greedy, the first of the equally good ones: a few cases for part 1 that report everything.
  while (missing.size > 0) {
    const best = sorted.reduce((found, unit) => (gain(unit) > gain(found) ? unit : found));
    for (const check of best.checks) missing.delete(check);
    parts.set(best.key, 1);
  }
  // The others in turn, beginning after part 1, which has some already. Sorted by table first,
  // so the cases of every table, the slow ones among them, spread over all parts.
  let next = 1;
  for (const { key } of sorted) {
    if (parts.has(key)) continue;
    parts.set(key, (next % of) + 1);
    next += 1;
  }
  if (parts.size !== units.length) throw new Error('two cases have the same key');
  return parts;
}

/** Whether a case is of this run, and whether the test over all checks is. */
export function sharded(units: readonly Unit[], shard = readShard()) {
  const parts = shard && deal(units, shard.of);
  return {
    takes: (key: string): boolean => {
      if (!shard || !parts) return true;
      const part = parts.get(key);
      if (part === undefined) throw new Error(`a case that was never listed: ${key}`);
      return part === shard.index;
    },
    takesCoverage: shard === undefined || shard.index === 1,
    /** Counts the test over all checks as a case. leak-gate/partial-reporter.ts reads this line. */
    summary: () => {
      const listed = shard ? units.filter(({ key }) => parts?.get(key) === shard.index) : units;
      const taken = listed.length + (!shard || shard.index === 1 ? 1 : 0);
      const name = shard ? `${String(shard.index)}/${String(shard.of)}` : 'all';
      return `mutation shard ${name}: ${String(taken)} of ${String(units.length + 1)} cases`;
    },
  };
}
