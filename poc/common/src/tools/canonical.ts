// The one spelling of arguments that is validated, hashed, stored and executed:
// - object keys in the order of their UTF-16 code units, at every depth;
// - strings and keys in Unicode NFC;
// - numbers as JSON writes them (`1.0` and `1` are one, `-0` is `0`);
// - a property that is `undefined` is left out; arrays keep their order.
// Refused: numbers that are not finite, strings with a lone surrogate or U+0000 (the database
// cannot hold them), and whatever is no JSON value.
import { createHash } from 'node:crypto';

export class NotCanonical extends Error {
  override readonly name = 'NotCanonical';
}

const MAX_DEPTH = 16;

function text(value: string): string {
  if (!value.isWellFormed() || value.includes('\u0000')) throw new NotCanonical('Not a text');
  return value.normalize('NFC');
}

/** A copy of `value` in canonical form. */
export function canonicalValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new NotCanonical('Nested too deeply');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return text(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new NotCanonical('Not a finite number');
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item, depth + 1));
  if (typeof value !== 'object') throw new NotCanonical('Not a JSON value');
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => [text(key), canonicalValue(item, depth + 1)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // Two spellings of one key would silently become one.
  if (new Set(entries.map(([key]) => key)).size !== entries.length) {
    throw new NotCanonical('A key appears twice');
  }
  // Defines an own property also for `__proto__`, which the strict schema then refuses.
  return Object.fromEntries(entries);
}

export const canonicalJson = (value: unknown): string => JSON.stringify(canonicalValue(value));

export const hashOf = (value: unknown): string =>
  createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
