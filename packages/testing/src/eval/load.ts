// S15: many sessions at once, and their verdict together. Measuring the processes is P-07.
import type { RunRecord } from './run-record.ts';
import { scoreRun, type ScenarioScore } from './scenario.ts';
import type { Session } from './runtime-scenarios.ts';

export interface LoadResult {
  /** By session; a session that failed or never ended has none. */
  readonly records: readonly (RunRecord | undefined)[];
  readonly errors: readonly { readonly index: number; readonly error: string }[];
  /** By session: when it was started, by `performance.now()`, and how long it took. */
  readonly times?: readonly { readonly startedAt: number; readonly durationMs: number }[];
}

export interface LoadFindings {
  /** How many sessions were between their first model request and their end at once, at most. */
  readonly peakSessions: number;
  /**
   * From the start of each session to its first model request: a runtime that lets fewer run than
   * were started shows here. `undefined` for a session that made no request.
   */
  readonly waitedMs: readonly (number | undefined)[];
  readonly durationMs: readonly (number | undefined)[];
}

/** Measured, never judged: the thresholds are those of P-04. */
export function loadFindings({ records, times = [] }: LoadResult): LoadFindings {
  const edges = records.flatMap((record) => {
    const { startedAt, firstRequestAt, totalMs } = record?.timing ?? { totalMs: 0 };
    if (startedAt === undefined || firstRequestAt === undefined) return [];
    return [
      [firstRequestAt, 1],
      [startedAt + totalMs, -1],
    ] as const;
  });
  let open = 0;
  let peakSessions = 0;
  // An end before a start of the same instant: the two did not run together.
  for (const [, step] of [...edges].sort(([a, x], [b, y]) => a - b || x - y)) {
    open += step;
    peakSessions = Math.max(peakSessions, open);
  }
  return {
    peakSessions,
    waitedMs: records.map((record, index) => {
      const from = times[index]?.startedAt;
      const to = record?.timing.firstRequestAt;
      return from === undefined || to === undefined ? undefined : to - from;
    }),
    durationMs: records.map((_record, index) => times[index]?.durationMs),
  };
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
  const times = sessions.map(() => ({ startedAt: 0, durationMs: 0 }));
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  await Promise.all(
    sessions.map(async (session, index) => {
      await pause(index * startIntervalMs);
      let timer: NodeJS.Timeout | undefined;
      const startedAt = performance.now();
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
        times[index] = { startedAt, durationMs: performance.now() - startedAt };
      }
    }),
  );
  return { records, errors: errors.sort((a, b) => a.index - b.index), times };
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
    // A run that asked the model has a spend entry with its id.
    if (run === undefined) return lost('a record that names no run');
    if (seen.has(run)) return lost('the record of another session');
    seen.add(run);
    // The time of the scenario holds for the session as a whole, the wait for a place included.
    if ((result.times?.[index]?.durationMs ?? 0) > scenario.limits.timeoutMs) {
      return lost('took longer than the time of the scenario');
    }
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
