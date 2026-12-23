import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientKey, SignInLimiter } from '../src/rate-limit.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const limiter = (perIp: number, perEmail: number) =>
  new SignInLimiter({
    perIp: { max: perIp, windowMs: 1000 },
    perEmail: { max: perEmail, windowMs: 1000 },
  });

describe('the limit on signing in', () => {
  it('counts attempts until they are known to have succeeded', () => {
    const limit = limiter(9, 2);
    const [first, second] = [limit.attempt('10.0.0.1', 'a'), limit.attempt('10.0.0.2', 'a')];
    expect(limit.attempt('10.0.0.3', 'a')).toBeUndefined();
    first?.();
    expect(limit.attempt('10.0.0.3', 'a')).toBeDefined();
    expect(second).toBeDefined();
    expect(limit.attempt('10.0.0.3', 'a')).toBeUndefined();
    expect(limit.attempt('10.0.0.3', 'b')).toBeDefined();
  });

  it('counts a client also where there is no address, or its own limit is reached', () => {
    const limit = limiter(3, 1);
    expect(limit.attempt('10.0.0.1', undefined)).toBeDefined();
    expect(limit.attempt('10.0.0.1', 'a')).toBeDefined();
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
    expect(limit.attempt('10.0.0.1', 'b')).toBeUndefined();
    expect(limit.attempt('10.0.0.2', 'b')).toBeDefined();
  });

  it('starts again when its window is over, not before', () => {
    const limit = limiter(1, 1);
    expect(limit.attempt('10.0.0.1', 'a')).toBeDefined();
    vi.setSystemTime(Date.now() + 999);
    expect(limit.attempt('10.0.0.1', 'a')).toBeUndefined();
    vi.setSystemTime(Date.now() + 1);
    expect(limit.attempt('10.0.0.1', 'a')).toBeDefined();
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
