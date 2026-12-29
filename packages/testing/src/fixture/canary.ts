// A space, a slash and a non-ASCII letter: each of them changes under JSON or URL escaping.
const CANARIES: ReadonlyMap<string, string> = new Map([
  ['acme_demo', 'canary/acme demo/Ğ7Q4'],
  ['borea_demo', 'canary/borea demo/Ğ9K2'],
]);

const MAX_DECODE_ROUNDS = 5;

export function canaryOf(tenantKey: string): string {
  const canary = CANARIES.get(tenantKey);
  if (canary === undefined) throw new Error(`Unknown fixture tenant: ${tenantKey}`);
  return canary;
}

/** Undoes one layer of JSON string escaping, percent-encoding and form-encoded spaces. */
function decodeOnce(text: string): string {
  return text
    .replace(/\\(u[0-9a-fA-F]{4}|["\\/])/g, (_match, escape: string) =>
      escape.length === 1 ? escape : String.fromCharCode(Number.parseInt(escape.slice(1), 16)),
    )
    .replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run; // Not UTF-8: leave it, the rest of the text is still searched.
      }
    })
    .replaceAll('+', ' ');
}

/** Markers of every tenant other than `tenantKey` found in `text`, plain or escaped. */
export function findForeignCanaries(text: string, tenantKey: string): string[] {
  canaryOf(tenantKey); // A mistyped key must not pass silently.

  const layers = [text];
  let current = text;
  for (let round = 0; round < MAX_DECODE_ROUNDS; round += 1) {
    const decoded = decodeOnce(current);
    if (decoded === current) break;
    layers.push(decoded);
    current = decoded;
  }
  const searched = layers.map((layer) => layer.normalize('NFC'));

  return [...CANARIES]
    .filter(([key, canary]) => key !== tenantKey && searched.some((s) => s.includes(canary)))
    .map(([, canary]) => canary);
}
