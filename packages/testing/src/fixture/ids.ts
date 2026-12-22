import { createHash } from 'node:crypto';
import { FIXTURE_NOW } from './clock.js';

/**
 * UUIDv7-shaped id: the fixture instant as timestamp, the rest from SHA-256 of seed and path.
 * The NUL separator keeps ("ab", "c") and ("a", "bc") apart.
 */
export function fixtureId(seed: string, path: string): string {
  const hash = createHash('sha256').update(`${seed}\u0000${path}`, 'utf8').digest('hex');
  const time = Date.parse(FIXTURE_NOW).toString(16).padStart(12, '0');
  const variant = ((Number.parseInt(hash.slice(3, 4), 16) & 0x3) | 0x8).toString(16);
  return [
    time.slice(0, 8),
    time.slice(8),
    `7${hash.slice(0, 3)}`,
    `${variant}${hash.slice(4, 7)}`,
    hash.slice(7, 19),
  ].join('-');
}
