import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientKey, Counter, DEFAULT_SIGN_IN_LIMITS, SignInLimiter } from '../src/rate-limit.ts';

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
