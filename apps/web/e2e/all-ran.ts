/**
 * Turns the run red when a listed test did not run. Playwright itself ends with success where every
 * test was skipped, from a fixture for example: the job `browser` would then have checked nothing.
 */
import type { Reporter, Suite, TestCase } from '@playwright/test/reporter';

/** What is wrong where `tests` are the tests that the run listed, at its end. */
export function missed(tests: readonly Pick<TestCase, 'outcome'>[]): string | undefined {
  if (tests.length === 0) return 'the run has no test';
  // `skipped` is also what a test that was never started says.
  const skipped = tests.filter((test) => test.outcome() === 'skipped').length;
  if (skipped === 0) return undefined;
  return `${String(skipped)} of ${String(tests.length)} tests did not run`;
}

export default class AllRan implements Reporter {
  private listed: TestCase[] = [];

  onBegin(_config: unknown, suite: Suite): void {
    this.listed = suite.allTests();
  }

  onEnd(): Promise<{ status: 'failed' } | undefined> {
    const problem = missed(this.listed);
    if (problem === undefined) return Promise.resolve(undefined);
    console.error(`all-ran: ${problem}`);
    return Promise.resolve({ status: 'failed' });
  }

  printsToStdio(): boolean {
    return false;
  }
}
