import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clientKey,
  Counter,
  DEFAULT_SIGN_IN_LIMITS,
  InFlight,
  SignInLimiter,
  SuccessLimiter,
} from '../src/rate-limit.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const limiter = (perPair: number, perEmail: number, perIp: number) => {
  const of = (max: number) => ({ max, windowMs: 1000 });
  return new SignInLimiter({ perPair: of(perPair), perEmail: of(perEmail), perIp: of(perIp) });
};
/** How many of `count` attempts are let through. */
const passed = (count: number, attempt: (index: number) => unknown) =>
  Array.from({ length: count }, (_, index) => attempt(index)).filter(Boolean).length;

describe('the limit on signing in', () => {
  it('is 10 failures of one client for an address, 100 of all for it, 50 of a client', () => {
    const minutes = 15 * 60_000;
    expect(DEFAULT_SIGN_IN_LIMITS).toEqual({
      perPair: { max: 10, windowMs: minutes },
      perEmail: { max: 100, windowMs: minutes },
      perIp: { max: 50, windowMs: minutes },
    });
    const limit = new SignInLimiter(DEFAULT_SIGN_IN_LIMITS);
    expect(passed(20, () => limit.attempt('10.0.0.1', 'a'))).toBe(10);
    // The person themselves, elsewhere, is not locked out by one client,
    expect(limit.attempt('10.0.0.2', 'a')).toBeDefined();
    // but by ten.
    expect(passed(200, (i) => limit.attempt(`10.0.1.${String(i % 20)}`, 'a'))).toBe(89);
    expect(limit.attempt('10.0.0.3', 'a')).toBeUndefined();
    expect(passed(100, (i) => limit.attempt('10.0.0.1', `b${String(i)}`))).toBe(40);
  });

  it('counts attempts until they are known to be no failure', () => {
    const limit = limiter(2, 9, 9);
    const [first, second] = [limit.attempt('10.0.0.1', 'a'), limit.attempt('10.0.0.1', 'a')];
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
    first?.();
    expect(limit.attempt('10.0.0.1', 'a')).toBeDefined();
    expect(second).toBeDefined();
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
  });

  it('counts a client also where there is no address', () => {
    const limit = limiter(9, 9, 2);
    expect(passed(3, () => limit.attempt('10.0.0.1', undefined))).toBe(2);
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
    expect(limit.attempt('10.0.0.2', 'a')).toBeDefined();
  });

  it('starts again when its window is over, not before, and takes nothing back from the next', () => {
    const limit = limiter(1, 1, 1);
    const old = limit.attempt('10.0.0.1', 'a');
    vi.setSystemTime(Date.now() + 999);
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
    vi.setSystemTime(Date.now() + 1);
    expect(limit.attempt('10.0.0.1', 'a')).toBeDefined();
    old?.();
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
  });
});

describe('the memory of the limit', () => {
  const counter = () => new Counter({ max: 2, windowMs: 1000 }, 3);
  const fill = (count: Counter, key: string, times: number) => {
    for (let i = 0; i < times; i++) if (count.allows(key)) count.take(key);
  };

  it('is bounded, and never forgets a key that has reached its limit', () => {
    const count = counter();
    fill(count, 'locked', 2);
    for (let i = 0; i < 1000; i++) {
      fill(count, `other ${String(i)}`, 1);
      expect(count.size).toBeLessThanOrEqual(3);
    }
    expect(count.allows('locked')).toBe(false);
  });

  it('lets nobody new in while everything it holds is locked', () => {
    const count = counter();
    for (const key of ['a', 'b', 'c']) fill(count, key, 2);
    expect(count.allows('d')).toBe(false);
    vi.setSystemTime(Date.now() + 1000);
    expect(count.allows('d')).toBe(true);
    fill(count, 'd', 1);
    expect(count.size).toBe(1);
  });

  it('holds nothing for what was refused or taken back', () => {
    const count = counter();
    expect(count.allows('a')).toBe(true);
    count.take('a')();
    expect(count.size).toBe(0);
  });
});

describe('a refusal', () => {
  it('is the first of its key once in a window, and says when that is over', () => {
    const count = new Counter({ max: 1, windowMs: 1000 });
    count.take('a');
    vi.setSystemTime(Date.now() + 400);
    expect(count.refuse('a')).toEqual({ first: true, retryAfterMs: 600 });
    expect(count.refuse('a')).toEqual({ first: false, retryAfterMs: 600 });
    vi.setSystemTime(Date.now() + 600);
    expect(count.allows('a')).toBe(true);
    count.take('a');
    expect(count.refuse('a')).toEqual({ first: true, retryAfterMs: 1000 });
  });

  it('is nobody’s first where only others filled the memory', () => {
    const count = new Counter({ max: 1, windowMs: 1000 }, 1);
    count.take('a');
    expect(count.allows('b')).toBe(false);
    expect(count.refuse('b')).toEqual({ first: false, retryAfterMs: 1000 });
  });

  it('takes one back once, however often it is asked to', () => {
    const count = new Counter({ max: 2, windowMs: 1000 });
    const undo = count.take('a');
    count.take('a');
    undo();
    undo();
    count.take('a');
    expect(count.allows('a')).toBe(false);
  });
});

describe('the limit on right passwords', () => {
  const limit = () =>
    new SuccessLimiter({
      perPerson: { max: 2, windowMs: 1000 },
      perClient: { max: 3, windowMs: 1000 },
    });

  it('is looked at without being used up', () => {
    const successes = limit();
    for (let i = 0; i < 9; i++) expect(successes.allows('10.0.0.1', 'a')).toBe(true);
    expect(successes.take('10.0.0.1', 'a')).toBeDefined();
    expect(successes.take('10.0.0.2', 'a')).toBeDefined();
    expect(successes.allows('10.0.0.3', 'a')).toBe(false);
    expect(successes.take('10.0.0.3', 'a')).toBeUndefined();
    expect(successes.allows('10.0.0.3', 'b')).toBe(true);
  });

  it('is one for everything that a client can call itself', () => {
    const successes = limit();
    for (const [i, email] of ['a', 'b', 'c'].entries()) {
      expect(successes.take(`2001:db8::${String(i)}`, email)).toBeDefined();
    }
    expect(successes.allows('2001:db8::9', 'd')).toBe(false);
    expect(successes.allows('2001:db8::9', undefined)).toBe(false);
    expect(successes.allows('2001:db8:0:1::9', 'd')).toBe(true);
  });
});

describe('the attempts of a client under way', () => {
  it('are two at most, and nobody is remembered after the last', () => {
    const under = new InFlight(2);
    const [first, second] = [under.enter('2001:db8::1'), under.enter('2001:db8::2')];
    expect(under.enter('2001:db8::3')).toBeUndefined();
    expect(under.enter('10.0.0.1')).toBeDefined();
    first?.();
    expect(under.enter('2001:db8::3')).toBeDefined();
    expect(under.enter('2001:db8::3')).toBeUndefined();
    second?.();
    // One of the client, of its site, and the one of IPv4.
    expect(under.size).toBe(3);
  });

  it('are four of a whole /48, however many clients it calls itself', () => {
    const under = new InFlight(2);
    const from = (network: number) => `2001:db8:7:${network.toString(16)}::1`;
    const all = Array.from({ length: 10 }, (_, i) => under.enter(from(i)));
    expect(all.filter((leave) => leave !== undefined)).toHaveLength(4);
    // Another site, and an address that is in none, are not held back.
    expect(under.enter('2001:db8:8::1')).toBeDefined();
    for (const ip of ['10.0.0.1', '::ffff:10.0.0.2', 'unknown']) {
      expect(under.enter(ip)).toBeDefined();
    }
    all[0]?.();
    expect(under.enter(from(99))).toBeDefined();
    expect(under.enter(from(98))).toBeUndefined();
  });

  it('take no memory once they are over', () => {
    const under = new InFlight(2);
    for (let i = 0; i < 1000; i++) {
      under.enter(`10.0.${String(i >> 8)}.${String(i & 255)}`)?.();
      under.enter(`2001:db8:${i.toString(16)}::1`)?.();
    }
    expect(under.size).toBe(0);
  });
});

describe('a client', () => {
  it.each([
    ['10.0.0.1', '10.0.0.1'],
    ['::ffff:10.0.0.1', '10.0.0.1'],
    ['::ffff:a00:1', '10.0.0.1'],
    ['0:0:0:0:0:ffff:10.0.0.1', '10.0.0.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:DB8:1:2::9', '2001:db8:1:2'],
    ['2001:db8:1:3::9', '2001:db8:1:3'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
    ['fe80::1%eth0', 'fe80:0:0:0'],
    ['', 'unknown'],
    ['client', 'unknown'],
  ])('%s is %s', (ip, key) => {
    expect(clientKey(ip)).toBe(key);
  });
});
