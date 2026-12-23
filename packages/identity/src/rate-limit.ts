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
  /** Of one client for one address. */
  readonly perPair: RateLimit;
  /** Of all clients together for one address. */
  readonly perEmail: RateLimit;
  /** Of one client for all addresses. */
  readonly perIp: RateLimit;
}

const WINDOW_MS = 15 * 60_000;
/** Few mistype their own password ten times; an office shares one address of the network. */
export const DEFAULT_SIGN_IN_LIMITS: SignInLimits = {
  perPair: { max: 10, windowMs: WINDOW_MS },
  perEmail: { max: 100, windowMs: WINDOW_MS },
  perIp: { max: 50, windowMs: WINDOW_MS },
};

/** Keys kept at most, of each kind. */
const MAX_KEYS = 100_000;

interface Window {
  count: number;
  readonly until: number;
}

/**
 * Its memory is bounded: with `maxKeys` keys the oldest one that is below its limit goes. One that
 * has reached it never does, or whoever is locked out could be freed by making enough others. If
 * all have, nobody new is let in; that takes `maxKeys` times `max` password hashes in one window.
 */
export class Counter {
  readonly #limit: RateLimit;
  readonly #maxKeys: number;
  readonly #windows = new Map<string, Window>();

  constructor(limit: RateLimit, maxKeys = MAX_KEYS) {
    this.#limit = limit;
    this.#maxKeys = maxKeys;
  }

  get size(): number {
    return this.#windows.size;
  }

  /** Whether another one would be within the limit. Counts and keeps nothing. */
  allows(key: string): boolean {
    this.#forgetOver();
    const window = this.#windows.get(key);
    if (window) return window.count < this.#limit.max;
    return this.#windows.size < this.#maxKeys || this.#oldestOpen() !== undefined;
  }

  /** Counts one that `allows` has just let through, and returns what takes it back. */
  take(key: string): () => void {
    let counted = this.#windows.get(key);
    if (!counted) {
      const old = this.#windows.size < this.#maxKeys ? undefined : this.#oldestOpen();
      if (old !== undefined) this.#windows.delete(old);
      counted = { count: 0, until: Date.now() + this.#limit.windowMs };
      this.#windows.set(key, counted);
    }
    const mine = counted;
    mine.count += 1;
    return () => {
      mine.count -= 1;
      // Not another window that has begun under the same key meanwhile.
      if (mine.count === 0 && this.#windows.get(key) === mine) this.#windows.delete(key);
    };
  }

  /** In the order they began, which is the order they end. */
  #forgetOver(): void {
    const now = Date.now();
    for (const [key, { until }] of this.#windows) {
      if (until > now) break;
      this.#windows.delete(key);
    }
  }

  #oldestOpen(): string | undefined {
    for (const [key, { count }] of this.#windows) if (count < this.#limit.max) return key;
    return undefined;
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
  readonly #pairs: Counter;
  readonly #emails: Counter;
  readonly #ips: Counter;

  constructor({ perPair, perEmail, perIp }: SignInLimits) {
    this.#pairs = new Counter(perPair);
    this.#emails = new Counter(perEmail);
    this.#ips = new Counter(perIp);
  }

  /**
   * Counts an attempt before it is made, so that many at once cannot pass together. `undefined`
   * when there were too many, and then it leaves no trace: every key that is kept has cost its
   * maker a password hash. Otherwise what to call when it was no failure after all, because only
   * failures count.
   */
  attempt(ip: string, email: string | undefined): (() => void) | undefined {
    const client = clientKey(ip);
    const counters: [Counter, string][] = [[this.#ips, client]];
    if (email !== undefined) {
      counters.push([this.#emails, email], [this.#pairs, `${client} ${email}`]);
    }
    if (!counters.every(([counter, key]) => counter.allows(key))) return undefined;
    const takeBack = counters.map(([counter, key]) => counter.take(key));
    return () => {
      for (const undo of takeBack) undo();
    };
  }
}
