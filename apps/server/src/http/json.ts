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
 * character, which it refuses, or a lone surrogate, which it would silently replace. Without
 * recursion: what a transform parsed out of a string can be deeper than the stack.
 */
export function unstorableText(value: unknown, path: readonly string[] = []): string[] {
  const bad = (text: string) => text.includes('\u0000') || !text.isWellFormed();
  /** A link to the node above: a copy of the whole path at every level would cost its square. */
  type At = { readonly name: string; readonly up: At | undefined } | undefined;
  const written = (at: At): string => {
    const names: string[] = [];
    for (let link = at; link; link = link.up) names.push(link.name);
    return [...path, ...names.reverse()].join('.');
  };
  const found = new Set<string>();
  const seen = new Set<object>();
  const open: [unknown, At][] = [[value, undefined]];
  for (let next = open.pop(); next && found.size < MAX_PATHS; next = open.pop()) {
    const [node, at] = next;
    if (typeof node === 'string') {
      if (bad(node)) found.add(written(at));
      continue;
    }
    if (typeof node !== 'object' || node === null || seen.has(node)) continue;
    seen.add(node);
    const entries: [unknown, unknown][] =
      node instanceof Map || node instanceof Set ? [...node.entries()] : Object.entries(node);
    // Reversed, so that the paths come out in the order of the value.
    for (const [key, child] of entries.reverse()) {
      // Such a name is no part of any path: it is not repeated.
      if (typeof key === 'string' && bad(key)) found.add(written(at));
      else open.push([child, { name: typeof key === 'string' ? key : '<key>', up: at }]);
    }
  }
  return [...found];
}

/** As many as a refusal reports. */
const MAX_PATHS = 10;
