import { describe, expect, it } from 'vitest';
import { canaryOf, findForeignCanaries } from './canary.js';

const own = canaryOf('acme_demo');
const other = canaryOf('borea_demo');

/** A strict JSON encoder: escapes the slash and every non-ASCII character. */
const asciiJson = (value: string): string =>
  JSON.stringify(value)
    .replaceAll('/', '\\/')
    .replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const FORMS: readonly (readonly [string, (canary: string) => string])[] = [
  ['plain', (c) => `see ${c} here`],
  ['JSON.stringify', (c) => JSON.stringify({ note: c })],
  ['ASCII-escaped JSON', asciiJson],
  ['doubly escaped JSON', (c) => JSON.stringify(asciiJson(c))],
  ['URL component', (c) => `https://example.org/?q=${encodeURIComponent(c)}`],
  [
    'lower-case percent escapes',
    (c) => encodeURIComponent(c).replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase()),
  ],
  ['form encoding', (c) => new URLSearchParams({ q: c }).toString()],
  ['URL-encoded JSON', (c) => encodeURIComponent(asciiJson(c))],
  ['NFD', (c) => c.normalize('NFD')],
  ['next to a broken escape', (c) => `%ff%fe ${encodeURIComponent(c)}`],
];

describe('canaries', () => {
  it('differ per tenant and reject unknown tenants', () => {
    expect(own).not.toBe(other);
    expect(() => canaryOf('nobody')).toThrow('Unknown fixture tenant');
    expect(() => findForeignCanaries('text', 'nobody')).toThrow('Unknown fixture tenant');
  });

  it('report nothing for clean text', () => {
    expect(findForeignCanaries('canary demo Ğ 100% + \\u00', 'acme_demo')).toEqual([]);
  });

  it.each(FORMS)("find the other tenant's marker: %s", (_name, encode) => {
    expect(findForeignCanaries(encode(other), 'acme_demo')).toEqual([other]);
  });

  it.each(FORMS)("ignore the tenant's own marker: %s", (_name, encode) => {
    expect(findForeignCanaries(encode(own), 'acme_demo')).toEqual([]);
  });

  it('use encodings that really differ from the plain marker', () => {
    expect(asciiJson(other)).not.toContain(other);
    expect(encodeURIComponent(other)).not.toContain(other);
  });
});
