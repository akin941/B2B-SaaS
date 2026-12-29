/**
 * How often signing in may fail and how often it may succeed, per client address and per e-mail
 * address, and how many attempts of one client may be under way. In memory, so per process and gone
 * with it (ADR-0026).
 */
import { BlockList, isIP } from 'node:net';

export interface RateLimit {
  /** How many are allowed in a window. */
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

/** Signing in with the right password has a price too: a hash each time, and a session. */
export interface SuccessLimits {
  /** Of one address, whoever its clients are. */
  readonly perPerson: RateLimit;
  /** Of one client, for all addresses. */
  readonly perClient: RateLimit;
  /** Attempts of one client that run or wait at the same time; an IPv6 /48 has twice as many. */
  readonly attemptsPerClient: number;
  /** Living sessions; a new one beyond that ends the oldest. */
  readonly sessionsPerPerson: number;
}

/**
 * Twice as often as a person can have sessions; and an office of a hundred that comes in behind one
 * address in the same quarter of an hour. With the failures above, one client then takes at most
 * 150 hashes in a window, of some 4500 that two slots make.
 */
export const DEFAULT_SUCCESS_LIMITS: SuccessLimits = {
  perPerson: { max: 20, windowMs: WINDOW_MS },
  perClient: { max: 100, windowMs: WINDOW_MS },
  attemptsPerClient: 2,
  sessionsPerPerson: 10,
};

/** Keys kept at most, of each kind. */
const MAX_KEYS = 100_000;

interface Window {
  count: number;
  readonly until: number;
  /** Somebody was refused in it already. */
  refused: boolean;
}

export interface Refused {
  /** Of its key in its window: worth an event, where the rest would only repeat it. */
  readonly first: boolean;
  readonly retryAfterMs: number;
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
      counted = { count: 0, until: Date.now() + this.#limit.windowMs, refused: false };
      this.#windows.set(key, counted);
    }
    const mine = counted;
    mine.count += 1;
    let taken = true;
    return () => {
      if (!taken) return;
      taken = false;
      mine.count -= 1;
      // Not another window that has begun under the same key meanwhile.
      if (mine.count === 0 && this.#windows.get(key) === mine) this.#windows.delete(key);
    };
  }

  /** For a key that `allows` has just refused. */
  refuse(key: string): Refused {
    const window = this.#windows.get(key);
    // Without one of its own it was refused because everything that is kept is at its limit.
    if (!window) return { first: false, retryAfterMs: this.#limit.windowMs };
    const first = !window.refused;
    window.refused = true;
    return { first, retryAfterMs: Math.max(0, window.until - Date.now()) };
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

type Counted = readonly (readonly [Counter, string])[];

/** All of them or none; what is returned takes them back. */
function takeAll(counted: Counted): (() => void) | undefined {
  if (!counted.every(([counter, key]) => counter.allows(key))) return undefined;
  const takeBack = counted.map(([counter, key]) => counter.take(key));
  return () => {
    for (const undo of takeBack) undo();
  };
}

/** Whether any limit that is reached refuses for the first time in its window. */
const firstRefusal = (counted: Counted): boolean =>
  counted
    .filter(([counter, key]) => !counter.allows(key))
    .map(([counter, key]) => counter.refuse(key).first)
    .includes(true);

/**
 * The /48 an IPv6 client is in, which one customer is often given whole: 65 536 clients by
 * `clientKey`. Of any other address there is none.
 */
export function clientSite(ip: string): string | undefined {
  const groups = clientKey(ip).split(':');
  return groups.length === 4 ? `${groups.slice(0, 3).join(':')}/48` : undefined;
}

/**
 * Attempts under way, by client, and for IPv6 also by the site it is in, which has twice as many. It
 * holds either only while one is.
 */
export class InFlight {
  readonly #max: number;
  readonly #running = new Map<string, number>();

  constructor(max: number) {
    this.#max = max;
  }

  get size(): number {
    return this.#running.size;
  }

  /** `undefined` when there are too many; otherwise what to call when this one is over. */
  enter(ip: string): (() => void) | undefined {
    const site = clientSite(ip);
    const limits: [string, number][] = [[clientKey(ip), this.#max]];
    if (site !== undefined) limits.push([site, 2 * this.#max]);
    if (limits.some(([key, max]) => (this.#running.get(key) ?? 0) >= max)) return undefined;
    for (const [key] of limits) this.#running.set(key, (this.#running.get(key) ?? 0) + 1);
    return () => {
      for (const [key] of limits) {
        const left = (this.#running.get(key) ?? 1) - 1;
        if (left > 0) this.#running.set(key, left);
        else this.#running.delete(key);
      }
    };
  }
}

export class SuccessLimiter {
  readonly #persons: Counter;
  readonly #clients: Counter;

  constructor({ perPerson, perClient }: Pick<SuccessLimits, 'perPerson' | 'perClient'>) {
    this.#persons = new Counter(perPerson);
    this.#clients = new Counter(perClient);
  }

  #counted(ip: string, email: string | undefined): Counted {
    const client = [this.#clients, clientKey(ip)] as const;
    return email === undefined ? [client] : [client, [this.#persons, email]];
  }

  /** Before a password is looked at. It takes nothing: a wrong one must not use up a success. */
  allows(ip: string, email: string | undefined): boolean {
    return this.#counted(ip, email).every(([counter, key]) => counter.allows(key));
  }

  /** Once the password was right: `undefined` where others at the same time were faster. */
  take(ip: string, email: string): (() => void) | undefined {
    return takeAll(this.#counted(ip, email));
  }

  firstRefusal(ip: string, email: string | undefined): boolean {
    return firstRefusal(this.#counted(ip, email));
  }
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
    return takeAll(this.#counted(ip, email));
  }

  /** For an attempt that was refused. */
  firstRefusal(ip: string, email: string | undefined): boolean {
    return firstRefusal(this.#counted(ip, email));
  }

  #counted(ip: string, email: string | undefined): Counted {
    const client = clientKey(ip);
    if (email === undefined) return [[this.#ips, client]];
    return [
      [this.#ips, client],
      [this.#emails, email],
      [this.#pairs, `${client} ${email}`],
    ];
  }
}
