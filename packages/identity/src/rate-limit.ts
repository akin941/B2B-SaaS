/**
 * How often signing in may fail, per client address and per e-mail address. In memory, so per
 * process and gone with it (ADR-0026).
 */
import { BlockList, isIP } from 'node:net';

export interface RateLimit {
  /** Failures allowed in a window. */
  readonly max: number;
  readonly windowMs: number;
}

export interface SignInLimits {
  readonly perIp: RateLimit;
  readonly perEmail: RateLimit;
}

/** Many people can share an office's address; few mistype their own password ten times. */
export const DEFAULT_SIGN_IN_LIMITS: SignInLimits = {
  perIp: { max: 50, windowMs: 15 * 60_000 },
  perEmail: { max: 10, windowMs: 15 * 60_000 },
};

/** Keys kept at most. Beyond it the oldest go, so that nobody can fill the memory. */
const MAX_KEYS = 100_000;

class Counter {
  readonly #limit: RateLimit;
  readonly #windows = new Map<string, { count: number; readonly until: number }>();

  constructor(limit: RateLimit) {
    this.#limit = limit;
  }

  /** Counts one, and says whether it is within the limit. */
  take(key: string): boolean {
    const now = Date.now();
    let window = this.#windows.get(key);
    if (!window || window.until <= now) {
      this.#windows.delete(key);
      window = { count: 0, until: now + this.#limit.windowMs };
      this.#windows.set(key, window);
      // In the order they began, which is the order they end.
      for (const [old, { until }] of this.#windows) {
        if (until > now && this.#windows.size <= MAX_KEYS) break;
        this.#windows.delete(old);
      }
    }
    if (window.count >= this.#limit.max) return false;
    window.count += 1;
    return true;
  }

  giveBack(key: string): void {
    const window = this.#windows.get(key);
    if (window && window.count > 0) window.count -= 1;
  }
}

/**
 * One key for everything a client can call itself: an IPv6 network of /64 is one subscriber, and an
 * IPv4 address may come in its mapped form. What is no address shares one key.
 */
export function clientKey(ip: string): string {
  const [address = ''] = ip.split('%');
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return 'unknown';
  const mapped = new BlockList();
  mapped.addSubnet('::ffff:0.0.0.0', 96, 'ipv6');
  const groups = groupsOf(address);
  if (mapped.check(address, 'ipv6')) {
    return groups
      .slice(6)
      .flatMap((group) => [group >> 8, group & 255])
      .join('.');
  }
  return groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':');
}

/** The eight numbers of a valid IPv6 address. */
function groupsOf(address: string): number[] {
  const hex = address.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    [Number(a) * 256 + Number(b), Number(c) * 256 + Number(d)]
      .map((group) => group.toString(16))
      .join(':'),
  );
  const [head = [], tail = []] = hex
    .split('::')
    .map((part) => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16))));
  return [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

export class SignInLimiter {
  readonly #ips: Counter;
  readonly #emails: Counter;

  constructor({ perIp, perEmail }: SignInLimits) {
    this.#ips = new Counter(perIp);
    this.#emails = new Counter(perEmail);
  }

  /**
   * Counts an attempt before it is made, so that many at once cannot pass together. `undefined`
   * when there were too many; otherwise what to call when it was no failure after all, because only
   * failures count.
   */
  attempt(ip: string, email: string | undefined): (() => void) | undefined {
    const client = clientKey(ip);
    if (!this.#ips.take(client)) return undefined;
    if (email !== undefined && !this.#emails.take(email)) return undefined;
    return () => {
      this.#ips.giveBack(client);
      if (email !== undefined) this.#emails.giveBack(email);
    };
  }
}
