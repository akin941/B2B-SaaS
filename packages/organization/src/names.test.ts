import { describe, expect, it } from 'vitest';
import { isSameName, normalizedName } from './names.ts';

describe('normalizedName', () => {
  it('composes and trims, so that ş written in two ways is one name', () => {
    expect(normalizedName('  Satış \t')).toBe('Satış');
    expect(normalizedName('Satis\u0327')).toBe('Satiş');
    expect(normalizedName('Satis\u0327')).toBe(normalizedName('Satiş'));
    expect(normalizedName('Satış ve İş / Ğ7')).toBe('Satış ve İş / Ğ7');
  });

  it('counts 1 to 200 characters after that, as code points', () => {
    expect(normalizedName(` ${'a'.repeat(200)} `)).toBe('a'.repeat(200));
    expect(normalizedName('a'.repeat(201))).toBeNull();
    expect(normalizedName('𝔸'.repeat(200))).not.toBeNull();
    expect(normalizedName('s\u0327'.repeat(200))).toBe('ş'.repeat(200));
    expect(normalizedName('   ')).toBeNull();
    expect(normalizedName('')).toBeNull();
  });

  it.each([
    ['NUL', '\u0000'],
    ['a tab', '\t'],
    ['a line feed', '\n'],
    ['a carriage return', '\r'],
    ['next line', '\u0085'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
    ['a soft hyphen', '\u00AD'],
    ['a zero width space', '\u200B'],
    ['a zero width joiner', '\u200D'],
    ['a word joiner', '\u2060'],
    ['a byte order mark', '\uFEFF'],
    ['a left-to-right mark', '\u200E'],
    ['an Arabic letter mark', '\u061C'],
    ['a right-to-left override', '\u202E'],
    ['an isolate', '\u2066'],
    ['a combining grapheme joiner', '\u034F'],
    ['a Hangul filler', '\u3164'],
    ['a lone surrogate', '\uD800'],
  ])('refuses %s inside a name', (_, character) => {
    expect(normalizedName(`Sa${character}tış`)).toBeNull();
  });
});

describe('isSameName', () => {
  it.each([
    ['Satış', 'SATIŞ'],
    ['ısı', 'ISI'],
    ['isi', 'ISI'],
    ['İş', 'iş'],
    ['İŞ', 'is\u0327'],
    ['ışık', 'IŞIK'],
    ['istanbul', 'İSTANBUL'],
    ['Info', 'INFO'],
    ['Destek', 'DESTEK'],
    ['Destek', 'destek'],
  ])('takes %s and %s for one name', (a, b) => {
    expect([isSameName(a, b), isSameName(b, a)]).toEqual([true, true]);
  });

  it.each([
    ['ısı', 'isi'],
    ['kış', 'kiş'],
    ['İz', 'ız'],
    ['KİR', 'KIR'],
    ['İl', 'Il'],
    ['İZ', 'IZ'],
    ['Satış', 'Satis'],
    ['Saha', 'Saha 2'],
  ])('keeps %s and %s apart', (a, b) => {
    expect([isSameName(a, b), isSameName(b, a)]).toEqual([false, false]);
  });

  it('does not follow the locale of the process', () => {
    // Under a Turkish locale `toLocaleLowerCase` would make ısı of ISI and keep it from isi.
    expect(isSameName('ISI', 'isi')).toBe(true);
  });
});
