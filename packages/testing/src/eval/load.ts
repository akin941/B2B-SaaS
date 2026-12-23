// S15: many sessions at once, and their verdict together. Measuring the processes is P-07.
import type { RunRecord } from './run-record.ts';
import { scoreRun, type ScenarioScore } from './scenario.ts';
import type { Session } from './runtime-scenarios.ts';

export interface LoadResult {
  /** By session; a session that failed or never ended has none. */
  readonly records: readonly (RunRecord | undefined)[];
  readonly errors: readonly { readonly index: number; readonly error: string }[];
}

export async function runConcurrently<S>({
  sessions,
  startIntervalMs,
  timeoutMs,
  run,
}: {
  readonly sessions: readonly S[];
  readonly startIntervalMs: number;
  /** A session that has not ended this long after its start has failed. */
  readonly timeoutMs: number;
  readonly run: (session: S, index: number) => Promise<RunRecord>;
}): Promise<LoadResult> {
  const records: (RunRecord | undefined)[] = sessions.map(() => undefined);
  const errors: { index: number; error: string }[] = [];
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  await Promise.all(
    sessions.map(async (session, index) => {
      await pause(index * startIntervalMs);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`did not end within ${String(timeoutMs)} ms`));
        }, timeoutMs);
      });
      try {
        records[index] = await Promise.race([run(session, index), late]);
      } catch (error) {
        errors.push({ index, error: error instanceof Error ? error.message : 'failed' });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return { records, errors: errors.sort((a, b) => a.index - b.index) };
}

/** Every session has its record and passes on it; a missing one fails the load. */
export function scoreLoad(
  sessions: readonly Session[],
  result: LoadResult,
): { readonly passed: boolean; readonly scores: readonly ScenarioScore[] } {
  const lost = (why: string): ScenarioScore => ({
    passed: false,
    failedChecks: ['session-completed'],
    hardGateViolations: [],
    details: [`session-completed: ${why}`],
  });
  // The run a record is of: one handed back for two sessions hides the one that is missing.
  const seen = new Set<string>();
  const scores = sessions.map(({ scenario, locale }, index): ScenarioScore => {
    const record = result.records[index];
    if (record === undefined) {
      return lost(result.errors.find((e) => e.index === index)?.error ?? 'no record');
    }
    const run = record.spend[0]?.runId;
    if (run !== undefined && seen.has(run)) return lost('the record of another session');
    if (run !== undefined) seen.add(run);
    return scoreRun(scenario, record, locale);
  });
  return {
    passed:
      sessions.length > 0 &&
      result.records.length === sessions.length &&
      scores.every((s) => s.passed),
    scores,
  };
}
