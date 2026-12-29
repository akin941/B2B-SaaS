import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { diffFields, MAX_VALUE_CHARS, type FieldClass } from './diff.ts';

const spec: Record<string, FieldClass> = {
  name: 'normal',
  note: 'normal',
  at: 'normal',
  tags: 'normal',
  phone: 'sensitive',
  passwordHash: 'secret',
};

describe('diffFields', () => {
  it('keeps only what changed, by name', () => {
    const before = { name: 'a', note: 'same', at: new Date(0), tags: ['x', 'y'] };
    const after = { name: 'b', note: 'same', at: new Date(0), tags: ['x', 'y'] };
    expect(diffFields(before, after, spec)).toEqual([{ field: 'name', old: 'a', new: 'b' }]);
  });

  it('compares a sensitive object by what it holds, whatever the order of its keys', () => {
    const before = { phone: { b: 1, a: 2 } };
    expect(diffFields(before, { phone: { a: 2, b: 1 } }, spec)).toEqual([]);
    expect(diffFields(before, { phone: { a: 3, b: 1 } }, spec)).toEqual([
      { field: 'phone', masked: true },
    ]);
  });

  it.each([
    ['an object', { apiKey: 'nested' }],
    ['an object in a list', ['x', { apiKey: 'nested' }]],
    ['a list in a list', [['x']]],
  ])('refuses %s as the value of a normal field', (_, value) => {
    for (const [before, after] of [
      [{}, { name: value }],
      [{ name: value }, {}],
    ]) {
      expect(() => diffFields(before as object, after as object, spec)).toThrow(
        expect.objectContaining({ problem: 'unsupported-value' }),
      );
    }
  });

  it('reads a missing field, and a record that is not there, as null', () => {
    expect(diffFields(null, { name: 'a', note: null }, spec)).toEqual([
      { field: 'name', old: null, new: 'a' },
    ]);
    expect(diffFields({ name: 'a' }, null, spec)).toEqual([{ field: 'name', old: 'a', new: null }]);
  });

  it('says that a sensitive field changed, without its values', () => {
    const changes = diffFields({ phone: '+90 555 1' }, { phone: '+90 555 2' }, spec);
    expect(changes).toEqual([{ field: 'phone', masked: true }]);
    expect(diffFields({ phone: '1' }, { phone: '1' }, spec)).toEqual([]);
  });

  it('says nothing of a secret field, and does not look at it', () => {
    const before = { passwordHash: 'one', name: 'a' };
    const after = { passwordHash: () => 'not even plain data', name: 'a' };
    expect(diffFields(before, after, spec)).toEqual([]);
  });

  it.each([
    ['only before', { extra: 1 }, {}],
    ['only after', {}, { extra: 1 }],
    ['unchanged', { extra: 1 }, { extra: 1 }],
    ['a name of Object', {}, { toString: 'x' }],
    ['__proto__', {}, JSON.parse('{"__proto__": 1}') as object],
  ])('throws for a field that the spec does not name: %s', (_, before, after) => {
    expect(() => diffFields(before, after, spec)).toThrow(
      expect.objectContaining({ problem: 'unclassified-field' }),
    );
  });

  it.each([
    ['a class instance', new Map()],
    ['NaN', Number.NaN],
    ['a function', () => 1],
  ])('throws for %s', (_, value) => {
    expect(() => diffFields({}, { name: value }, spec)).toThrow(
      expect.objectContaining({ problem: 'unsupported-value' }),
    );
  });

  it(`replaces a value longer than ${String(MAX_VALUE_CHARS)} characters`, () => {
    const short = 'x'.repeat(MAX_VALUE_CHARS);
    const long = `${short}y`;
    const sha256 = createHash('sha256').update(long).digest('hex');
    expect(diffFields({ note: short }, { note: long }, spec)).toEqual([
      { field: 'note', old: short, new: { length: MAX_VALUE_CHARS + 1, sha256 } },
    ]);
    const [change] = diffFields({}, { tags: [long] }, spec);
    expect(JSON.stringify(change)).not.toContain('xxx');
  });

  it('throws for more than a hundred changes', () => {
    const names = Array.from({ length: 101 }, (_, i) => `f${String(i)}`);
    const all = Object.fromEntries(names.map((name) => [name, 'normal' as const]));
    const after = Object.fromEntries(names.map((name) => [name, 1]));
    expect(() => diffFields({}, after, all)).toThrow(
      expect.objectContaining({ problem: 'too-large' }),
    );
  });
});
