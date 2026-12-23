/** One spelling of a name, and when two names are the same to a reader. */
export const MAX_NAME_CHARS = 200;

/**
 * Control and format characters (line breaks, zero width and direction changes among them), line and
 * paragraph separators, and whatever else is drawn as nothing.
 */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * The name as it is stored: composed (NFC) and trimmed. `null` where that is empty, longer than 200
 * characters, or holds a character that does not show.
 */
export function normalizedName(raw: string): string | null {
  const name = raw.normalize('NFC').trim();
  // Code points, as the database counts them.
  const length = Array.from(name).length;
  return length >= 1 && length <= MAX_NAME_CHARS && !UNSEEN.test(name) ? name : null;
}

/**
 * What two names are compared by: the Turkish case rule (I is ı, İ is i) and the default one. No
 * `toLocaleLowerCase`: that follows the locale of the process.
 */
function comparisonKeys(name: string): readonly [turkish: string, common: string] {
  const composed = name.normalize('NFC');
  const turkish = composed.replaceAll('İ', 'i').replaceAll('I', 'ı').toLowerCase();
  // The default rule makes İ an i with a combining dot above: the dot says nothing on an i.
  const common = composed.toLowerCase().replaceAll('i\u0307', 'i');
  return [turkish, common];
}

/** Whether two names are one under either case rule. */
export function isSameName(a: string, b: string): boolean {
  const [turkishA, commonA] = comparisonKeys(a);
  const [turkishB, commonB] = comparisonKeys(b);
  return turkishA === turkishB || commonA === commonB;
}
