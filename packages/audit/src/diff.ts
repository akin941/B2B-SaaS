/** What changed in a record, as far as an audit event may say it. */
import { createHash } from 'node:crypto';

/**
 * `normal`: old and new value are kept. `sensitive`: only that the field changed. `secret`: nothing
 * at all, and the value is not even looked at.
 */
export type FieldClass = 'normal' | 'sensitive' | 'secret';

export type Json =
  string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export type FieldChange =
  | { readonly field: string; readonly old: Json; readonly new: Json }
  | { readonly field: string; readonly masked: true };

/** A longer value is replaced by its length and SHA-256. */
export const MAX_VALUE_CHARS = 500;
export const MAX_FIELD_CHANGES = 100;

/** Thrown where an entry cannot be written as it is. Names paths and limits, never a value. */
export class AuditEntryError extends Error {
  override readonly name = 'AuditEntryError';
  readonly problem:
    'unclassified-field' | 'unsupported-value' | 'too-large' | 'invalid' | 'context';

  constructor(problem: AuditEntryError['problem'], detail: string) {
    super(`Invalid audit entry (${problem}): ${detail}`);
    this.problem = problem;
  }
}

/** One spelling per value, keys in order. Anything that is not plain data is refused. */
function plain(value: unknown, field: string): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => plain(item, field));
  if (typeof value === 'object') {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const entries = Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, plain(item, field)] as const);
      return Object.fromEntries(entries);
    }
  }
  throw new AuditEntryError('unsupported-value', field);
}

/** A value that is kept: a scalar, or a list of scalars. An object could hide a secret. */
function kept(value: Json, field: string): Json {
  const flat = (item: Json) => item === null || typeof item !== 'object';
  if (flat(value) || (Array.isArray(value) && value.every(flat))) return capped(value);
  throw new AuditEntryError('unsupported-value', field);
}

function capped(value: Json): Json {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= MAX_VALUE_CHARS) return value;
  return { length: text.length, sha256: createHash('sha256').update(text).digest('hex') };
}

const read = (record: object | null, field: string): unknown =>
  record !== null && Object.hasOwn(record, field)
    ? (record as Record<string, unknown>)[field]
    : undefined;

/**
 * The fields that differ, by name. `before` is null for a new record, `after` for a removed one.
 * `spec` classifies every field that either has: one that it does not name is an error, so that a
 * column added later cannot end up in the audit by default. A missing field reads as null. A
 * `normal` field holds a scalar or a list of scalars.
 *
 * @throws AuditEntryError
 */
export function diffFields(
  before: object | null,
  after: object | null,
  spec: Readonly<Record<string, FieldClass>>,
): FieldChange[] {
  const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changes: FieldChange[] = [];
  for (const field of [...fields].sort()) {
    const kind = Object.hasOwn(spec, field) ? spec[field] : undefined;
    if (kind === 'secret') continue;
    if (kind !== 'normal' && kind !== 'sensitive') {
      throw new AuditEntryError('unclassified-field', field);
    }
    const old = plain(read(before, field), field);
    const next = plain(read(after, field), field);
    if (JSON.stringify(old) === JSON.stringify(next)) continue;
    changes.push(
      kind === 'sensitive'
        ? { field, masked: true }
        : { field, old: kept(old, field), new: kept(next, field) },
    );
  }
  if (changes.length > MAX_FIELD_CHANGES) {
    throw new AuditEntryError('too-large', `more than ${String(MAX_FIELD_CHANGES)} fields`);
  }
  return changes;
}
