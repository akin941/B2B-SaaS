/** A Vitest JSON report, read strictly: a report that cannot be understood is an error. */
import { readFileSync } from 'node:fs';

/** The root scripts of the database suites: those the `db` step of gate.sh runs. */
export const DATABASE_SCRIPTS: readonly string[] = ['test:db', 'test:leak'];

/** run-tests.ts writes it next to the reports. */
export const OUTCOME = 'outcome.json';

export interface SuiteOutcome {
  run: number;
  suite: string;
  exit: number | null;
  /** What failed without leaving a failed test file behind. */
  unaccounted: string[];
}

export function readOutcome(file: string): SuiteOutcome[] {
  const { suites } = (JSON.parse(readFileSync(file, 'utf8')) ?? {}) as { suites?: SuiteOutcome[] };
  if (!Array.isArray(suites) || suites.some((suite) => !Array.isArray(suite.unaccounted))) {
    throw new Error(`${file} is not an outcome of run-tests`);
  }
  return suites;
}

export interface TestFile {
  name: string;
  status: string;
  assertionResults: { fullName: string; status: string }[];
}

export function readReport(file: string): TestFile[] {
  const report = JSON.parse(readFileSync(file, 'utf8')) as { testResults?: unknown } | null;
  const results = report?.testResults;
  const text = (value: unknown) => typeof value === 'string' && value !== '';
  const ok =
    Array.isArray(results) &&
    (results as (Partial<TestFile> | null)[]).every(
      (result) =>
        result !== null &&
        text(result.name) &&
        text(result.status) &&
        Array.isArray(result.assertionResults) &&
        (result.assertionResults as (Partial<TestFile['assertionResults'][number]> | null)[]).every(
          (test) => test !== null && text(test.fullName) && text(test.status),
        ),
    );
  if (!ok) throw new Error(`${file} is not a Vitest JSON report`);
  return results as TestFile[];
}
