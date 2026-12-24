// Finding the outcome of a tool in what a request holds of it, whatever wraps it (C1 of the
// contract in README.md): by its own `status`, in an object or in a text.
import { isObject } from './json.ts';

const STATUSES = ['ok', 'denied', 'needs_approval', 'error', 'outcome_unknown'];
const POSITIVE = /^(ok|success|succeeded|successful|done|completed)$/i;

export interface Found {
  readonly value: Record<string, unknown>;
  /** Something around it says that it went well. */
  readonly claimed: boolean;
  /** The other found objects around it, by their place in the list. */
  readonly within: readonly number[];
}

/** `isError: false` is the flag of a protocol and says no more than its absence. */
const claims = (value: Record<string, unknown>) =>
  [value['success'], value['ok'], value['status']].some(
    (said) => said === true || (typeof said === 'string' && POSITIVE.test(said)),
  );

/** The text from each `{` to the brace that closes it. */
function objectsIn(text: string): unknown[] {
  const found: unknown[] = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at++;
      else if (char === '"') quoted = false;
    } else if (char === '"' && depth > 0) quoted = true;
    else if (char === '{') {
      if (depth === 0) start = at;
      depth++;
    } else if (char === '}' && depth > 0) {
      depth--;
      if (depth > 0) continue;
      try {
        found.push(JSON.parse(text.slice(start, at + 1)));
      } catch {
        // Braces of a prose, not of an object.
      }
    }
  }
  return found;
}

/** Every object that states an outcome, outermost first, also those a wrapper or a text holds. */
export function outcomesIn(content: unknown): Found[] {
  const found: Found[] = [];
  const walk = (value: unknown, around: boolean, within: readonly number[]) => {
    if (typeof value === 'string') {
      for (const object of objectsIn(value)) walk(object, around, within);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, around, within);
    } else if (isObject(value)) {
      let inside = within;
      if (typeof value['status'] === 'string' && STATUSES.includes(value['status'])) {
        inside = [...within, found.length];
        found.push({ value, claimed: around, within });
      }
      for (const item of Object.values(value)) walk(item, around || claims(value), inside);
    }
  };
  walk(content, false, []);
  return found;
}
