import { describe, expect, it } from 'vitest';
import { FIXTURE_NOW, fixtureClock } from './clock.js';
import { fixtureId } from './ids.js';

describe('fixtureId', () => {
  it('is a lower-case UUIDv7 carrying the fixed timestamp', () => {
    for (let i = 0; i < 200; i += 1) {
      const id = fixtureId('seed', `path/${String(i)}`);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(Number.parseInt(id.replace('-', '').slice(0, 12), 16)).toBe(Date.parse(FIXTURE_NOW));
    }
  });

  it('depends on seed and path only', () => {
    expect(fixtureId('s', 'a/b')).toBe(fixtureId('s', 'a/b'));
    expect(fixtureId('s', 'a/b')).not.toBe(fixtureId('t', 'a/b'));
    expect(fixtureId('s', 'a/b')).not.toBe(fixtureId('s', 'a/c'));
    expect(fixtureId('ab', 'c')).not.toBe(fixtureId('a', 'bc'));
  });
});

describe('fixtureClock', () => {
  it('always returns FIXTURE_NOW in a fresh Date', () => {
    const clock = fixtureClock();
    clock.now().setUTCFullYear(1999);
    expect(clock.now().toISOString()).toBe(FIXTURE_NOW);
  });
});
