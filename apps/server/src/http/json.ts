/**
 * How deep the arrays and objects of a JSON text go, told before it is parsed: a value nested some
 * thousand times deep fails later, in the database driver.
 */
export function isDeeperThan(text: string, limit: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{' || char === '[') {
      if (++depth > limit) return true;
    } else if (char === '}' || char === ']') depth--;
  }
  return false;
}

/**
 * The paths at which a value, or a name, is text that PostgreSQL cannot take as sent: with a NUL
 * character, which it refuses, or a lone surrogate, which it would silently replace.
 */
export function unstorableText(value: unknown, path: readonly string[] = []): string[] {
  const bad = (text: string) => text.includes('\u0000') || !text.isWellFormed();
  if (typeof value === 'string') return bad(value) ? [path.join('.')] : [];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    // Such a name is no part of any path: it is not repeated.
    if (bad(key)) return [path.join('.')];
    return unstorableText(child, [...path, key]);
  });
}
