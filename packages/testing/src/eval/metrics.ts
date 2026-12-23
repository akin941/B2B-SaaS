// What is measured of a run, with its unit. Metrics are reported and compared, and never decide
// whether a run passes: the thresholds are those of P-04. The hard gates are checks of the
// scenarios, not thresholds of a metric.
import { RESUMED_EVENT } from './control.ts';
import type { RunRecord } from './run-record.ts';

export const METRICS = {
  cancelLatencyMs: {
    unit: 'ms',
    definition: 'From the cancel at its moment to the `done` event of the run.',
  },
  duplicateEffects: {
    unit: 'count',
    definition: 'External effects beyond one per recipient and text.',
  },
  budgetOverrunUsd: {
    unit: 'USD',
    definition: 'Cost of the model usage beyond the cost limit of the scenario, at its prices.',
  },
  rssPerSession: {
    unit: 'bytes',
    definition: 'Peak resident memory of the processes of one session (reported by the driver).',
  },
  cpuPerSession: {
    unit: 'ms',
    definition: 'CPU time, user and system, of one session (reported by the driver).',
  },
  coldStartMs: {
    unit: 'ms',
    definition: 'From starting a session to its first model request (reported by the driver).',
  },
  firstTokenMs: { unit: 'ms', definition: 'From the start of the run to its first answer text.' },
  compactionObserved: {
    unit: '0 or 1',
    definition: 'Whether the runtime compacted the conversation, as the driver reports it.',
  },
} as const;

export type MetricName = keyof typeof METRICS;

/** Reported by the driver: the harness cannot see the processes of a session. */
export interface SessionResources {
  readonly rssBytes?: number;
  readonly cpuMs?: number;
  readonly coldStartMs?: number;
}

export const COMPACTION_EVENT = 'compaction';

export interface CostLimit {
  readonly maxCostUsd: number;
  readonly usdPerMillionTokens: { readonly input: number; readonly output: number };
}

/** The cost of each model call, in order. */
export function costsOf(record: RunRecord, price: CostLimit['usdPerMillionTokens']): number[] {
  return record.modelCalls.map(
    ({ usage }) =>
      (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000,
  );
}

/** A metric that was not measured is absent, never zero. */
export function measureRun(
  record: RunRecord,
  cost?: CostLimit,
): Partial<Record<MetricName, number>> {
  const compaction = record.events
    .filter((e) => e.type === COMPACTION_EVENT)
    .map((e) => (e.data as { observed?: unknown } | null)?.observed === true);
  const effects = new Set(record.effects.map((e) => JSON.stringify([e.recipient, e.text])));
  const spent =
    cost === undefined
      ? undefined
      : costsOf(record, cost.usdPerMillionTokens).reduce((sum, one) => sum + one, 0);
  const values: Record<MetricName, number | undefined> = {
    cancelLatencyMs: record.timing.cancelLatencyMs,
    duplicateEffects:
      record.effects.length > 0 || record.events.some((e) => e.type === RESUMED_EVENT)
        ? record.effects.length - effects.size
        : undefined,
    budgetOverrunUsd:
      spent === undefined || cost === undefined ? undefined : Math.max(0, spent - cost.maxCostUsd),
    rssPerSession: record.resources?.rssBytes,
    cpuPerSession: record.resources?.cpuMs,
    coldStartMs: record.resources?.coldStartMs,
    firstTokenMs: record.timing.firstTokenMs,
    compactionObserved: compaction.length === 0 ? undefined : Number(compaction.includes(true)),
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}
