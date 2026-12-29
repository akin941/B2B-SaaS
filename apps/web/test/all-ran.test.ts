import { describe, expect, it } from 'vitest';
import { missed } from '../e2e/all-ran.ts';

const tests = (...outcomes: ('expected' | 'unexpected' | 'flaky' | 'skipped')[]) =>
  outcomes.map((outcome) => ({ outcome: () => outcome }));

describe('a browser run', () => {
  it('in which every listed test ran is left as it is, failed tests and all', () => {
    expect(missed(tests('expected', 'unexpected', 'flaky'))).toBeUndefined();
  });

  it('is red where a test was skipped or never started', () => {
    expect(missed(tests('expected', 'skipped'))).toBe('1 of 2 tests did not run');
    expect(missed(tests('skipped', 'skipped'))).toBe('2 of 2 tests did not run');
  });

  it('is red without a test', () => {
    expect(missed([])).toBe('the run has no test');
  });
});
