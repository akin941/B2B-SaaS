/** How much of a caller's address is kept: the network, not the host. */
import { isIP } from 'node:net';

/** The eight groups of an IPv6 address that `isIP` accepted. */
function groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  let text = address;
  if (dotted) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted.slice(1).map(Number);
    text = `${address.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const of = (part: string) => (part === '' ? [] : part.split(':').map((g) => parseInt(g, 16)));
  const before = of(head);
  if (tail === undefined) return before;
  const after = of(tail);
  return [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

/**
 * IPv4: /24. IPv6: /48. An IPv4-mapped or 6to4 (2002::/16) address counts as the IPv4 address in
 * it. Anything that is not an address is null.
 */
export function clientIpPrefix(address: string | null | undefined): string | null {
  if (typeof address !== 'string') return null;
  const [bare = ''] = address.split('%');
  const family = isIP(bare);
  if (family === 4) return `${bare.split('.').slice(0, 3).join('.')}.0/24`;
  if (family !== 6) return null;
  const all = groups(bare);
  const ofIpv4 = (high: number, low: number) =>
    `${String(high >> 8)}.${String(high & 255)}.${String(low >> 8)}.0/24`;
  // Both carry an IPv4 address, which a /48 would keep whole.
  if (all.slice(0, 5).every((group) => group === 0) && all[5] === 0xffff) {
    return ofIpv4(all[6] ?? 0, all[7] ?? 0);
  }
  if (all[0] === 0x2002) return ofIpv4(all[1] ?? 0, all[2] ?? 0);
  return `${all
    .slice(0, 3)
    .map((group) => group.toString(16))
    .join(':')}::/48`;
}
