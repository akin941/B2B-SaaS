/** How the mutation cases are dealt to shards. The real case list: scripts/ci/__tests__. */
import { describe, expect, it } from 'vitest';
import { deal, MUTATION_PARTS, readShard, sharded } from './shard.ts';

describe('readShard', () => {
  it('takes everything when the variable is not set', () => {
    expect(readShard(undefined)).toBeUndefined();
  });

  it.each([
    ['1/4', 1],
    ['4/4', 4],
  ])('reads %s', (value, index) => {
    expect(readShard(value)).toEqual({ index, of: MUTATION_PARTS });
  });

  it.each(['', ' ', '1', '1/', '/4', '0/4', '5/4', '1/0', '01/4', '1/4 ', '1/4/4', '-1/4', 'a/b'])(
    'fails loudly on %j',
    (value) => {
      expect(() => readShard(value)).toThrow('must be i/n');
    },
  );

  it.each(['1/1', '1/3', '2/5', '12/12'])('refuses %j, another n than the shards have', (value) => {
    expect(() => readShard(value)).toThrow('n = 4');
  });

  it('says what a run takes, the test over all checks counted', () => {
    const units = 'abcdefg'.split('').map((key) => ({ key, checks: key === 'a' ? ['only'] : [] }));
    expect(sharded(units, undefined).summary()).toBe('mutation shard all: 8 of 8 cases');
    const counts = [1, 2, 3, 4].map((index) => {
      const line = sharded(units, { index, of: 4 }).summary();
      return Number(/: (\d+) of 8 cases$/.exec(line)?.[1]);
    });
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(8);
  });
});

describe('deal', () => {
  const units = Array.from({ length: 40 }, (_, i) => ({
    key: `table${String(i % 4)} | case ${String(i)}`,
    checks: i === 37 ? ['rare'] : i % 5 === 0 ? ['common'] : [],
  }));
  const keys = units.map((unit) => unit.key);

  it.each([1, 3, 4, 7])('gives every case one of %i parts, whatever their order', (of) => {
    const parts = deal(units, of);
    expect([...parts.keys()].sort()).toEqual([...keys].sort());
    expect([...new Set(parts.values())].sort()).toHaveLength(of);
    expect(deal([...units].reverse(), of)).toEqual(parts);
  });

  it('gives part 1 cases that together report every check', () => {
    const parts = deal(units, 4);
    const first = units.filter((unit) => parts.get(unit.key) === 1).flatMap((unit) => unit.checks);
    expect(first).toEqual(expect.arrayContaining(['rare', 'common']));
  });

  it('refuses two cases with one key', () => {
    expect(() => deal([...units, ...units.slice(0, 1)], 4)).toThrow('same key');
  });

  it('takes each case in exactly one run, and all of them without the variable', () => {
    const runs = [1, 2, 3].map((index) => sharded(units, { index, of: 3 }));
    for (const key of keys) {
      expect(runs.filter((one) => one.takes(key))).toHaveLength(1);
      expect(sharded(units, undefined).takes(key)).toBe(true);
    }
    expect(runs.map((one) => one.takesCoverage)).toEqual([true, false, false]);
    expect(() => runs[0]?.takes('another')).toThrow('never listed');
  });
});
