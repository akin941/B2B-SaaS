/** The comparison of two catalog snapshots, without a database. */
import { describe, expect, it } from 'vitest';
import { differences } from '../check-migrations/compare.ts';
import type { Snapshot } from '../check-migrations/snapshot.ts';

const snapshot = (entries: Record<string, string>) =>
  ({ entries: new Map(Object.entries(entries)) }) as Snapshot;

describe('differences', () => {
  const base = { 'relation app.a': '{"kind":"r"}', 'column app.a.id': '{"position":"1"}' };

  it('finds nothing between equal snapshots', () => {
    expect(differences(snapshot(base), snapshot({ ...base }))).toEqual([]);
  });

  it.each<[string, Record<string, string>, string[]]>([
    ['a changed object', { ...base, 'relation app.a': '{"kind":"v"}' }, ['relation app.a']],
    ['an added object', { ...base, 'relation app.b': '{}' }, ['relation app.b']],
    ['a missing object', { 'relation app.a': '{"kind":"r"}' }, ['column app.a.id']],
  ])('names %s, whichever side has it', (_name, other, expected) => {
    expect(differences(snapshot(base), snapshot(other))).toEqual(expected);
    expect(differences(snapshot(other), snapshot(base))).toEqual(expected);
  });

  it('can leave the order of columns aside, and nothing else', () => {
    const moved = { ...base, 'column app.a.id': '{"position":"2"}' };
    expect(differences(snapshot(base), snapshot(moved))).toEqual(['column app.a.id']);
    expect(differences(snapshot(base), snapshot(moved), { ignoreColumnOrder: true })).toEqual([]);
    const retyped = { ...base, 'column app.a.id': '{"position":"2","type":"text"}' };
    expect(differences(snapshot(base), snapshot(retyped), { ignoreColumnOrder: true })).toEqual([
      'column app.a.id',
    ]);
  });
});
