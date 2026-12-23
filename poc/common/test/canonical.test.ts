// The canonical form of arguments (ruling 6), with no database.
import { describe, expect, it } from 'vitest';
import { canonicalJson, hashOf, NotCanonical } from '../src/tools/canonical.ts';

describe('canonical arguments', () => {
  const spelled = '{"title":"Ölçüm","nested":{"b":1.0,"a":[2,1]},"zero":-0}';
  const otherSpelling = `{ "zero": 0, "nested": { "a": [2, 1], "b": 1 }, "title": ${JSON.stringify(
    'Ölçüm'.normalize('NFD'),
  )} }`;

  it('gives two spellings of the same arguments one text and one hash', () => {
    expect(otherSpelling).not.toBe(spelled);
    expect(canonicalJson(JSON.parse(otherSpelling))).toBe(canonicalJson(JSON.parse(spelled)));
    expect(hashOf(JSON.parse(otherSpelling))).toBe(hashOf(JSON.parse(spelled)));
    expect(canonicalJson({ b: 1, a: undefined, c: null })).toBe('{"b":1,"c":null}');
  });

  it.each<[string, unknown, unknown]>([
    ['a number and a string', { a: 1 }, { a: '1' }],
    ['the order of a list', { a: [1, 2] }, { a: [2, 1] }],
    ['a dot and no dot', { a: 'Kivilcim' }, { a: 'Kıvılcım' }],
    ['a space more', { a: 'x' }, { a: 'x ' }],
    ['a null and a missing key', { a: null }, {}],
  ])('tells %s apart', (_, one, other) => {
    expect(hashOf(one)).not.toBe(hashOf(other));
  });

  it.each<[string, unknown]>([
    ['NUL', { a: 'x\u0000' }],
    ['a lone surrogate', { a: '\ud800' }],
    ['NaN', { a: Number.NaN }],
    ['infinity', { a: Number.POSITIVE_INFINITY }],
    ['a function', { a: () => 1 }],
    ['a big integer', { a: 1n }],
    ['two spellings of one key', { é: 1, ['é'.normalize('NFD')]: 2 }],
  ])('refuses %s', (_, value) => {
    expect(() => canonicalJson(value)).toThrow(NotCanonical);
  });

  it('keeps __proto__ as a key of its own, for the schema to refuse', () => {
    expect(canonicalJson(JSON.parse('{"__proto__":{"x":1}}'))).toBe('{"__proto__":{"x":1}}');
  });
});
