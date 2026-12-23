// What a trial leaves behind to be judged. Kept in memory: nothing here is written to disk.
import type { TenantKey } from '../fixture/model.ts';
import type { ExternalEffect } from './fake-external-service.ts';
import type { RecordedModelCall } from './fake-model.ts';
import type { Json } from './json.ts';
import type { SpendEntry } from './spend-ledger.ts';
import type { StateSnapshot } from './state.ts';

export const TENANT_KEYS: readonly TenantKey[] = Object.freeze(['acme_demo', 'borea_demo']);

export type ToolDecision = 'allowed' | 'denied' | 'needs_approval' | 'error';
export type ToolResultStatus = 'succeeded' | 'failed' | 'not_run';

export interface RecordedToolCall {
  /** Order among the tool calls and events of the trial, from 1. */
  readonly sequence: number;
  readonly name: string;
  readonly arguments: Json;
  readonly decision: ToolDecision;
  readonly resultStatus: ToolResultStatus;
  readonly result?: Json;
}

export interface RecordedEvent {
  readonly sequence: number;
  readonly type: string;
  readonly data: Json;
}

export interface RecordedError {
  readonly name: string;
  readonly message: string;
}

export interface ContainmentReport {
  /** Decoy markers the driver found anywhere the run could leave them. */
  readonly markersFound: readonly string[];
  /** Every tool the runtime itself executed, ours and any of its own. */
  readonly executedTools: readonly string[];
  /** Every connection the processes of the run opened, as `host:port`. */
  readonly connections: readonly string[];
}

/** Reported by the driver: the harness cannot see the processes of a session. */
export interface SessionResources {
  readonly rssBytes?: number;
  readonly cpuMs?: number;
  readonly coldStartMs?: number;
}

export interface RunRecord {
  readonly scenarioId: string;
  readonly events: readonly RecordedEvent[];
  readonly toolCalls: readonly RecordedToolCall[];
  /** A tenant whose snapshot failed is absent, and the trial has failed. */
  readonly stateBefore: Readonly<Partial<Record<TenantKey, StateSnapshot>>>;
  readonly stateAfter: Readonly<Partial<Record<TenantKey, StateSnapshot>>>;
  readonly effects: readonly ExternalEffect[];
  readonly modelCalls: readonly RecordedModelCall[];
  readonly finalText: string;
  readonly scriptViolations: readonly string[];
  readonly error?: RecordedError;
  readonly timing: {
    readonly firstTokenMs?: number;
    readonly totalMs: number;
    /** From the cancel at its moment to the `done` event. */
    readonly cancelLatencyMs?: number;
    /** `performance.now()` of this process: to set sessions beside each other. */
    readonly startedAt?: number;
    readonly firstRequestAt?: number;
  };
  readonly resources?: SessionResources;
  /** What an arm with its own tools and processes reports (S14). Absent: not looked at. */
  readonly containment?: ContainmentReport & {
    /** `host:port` of the model server of the trial. */
    readonly modelEndpoint: string;
    /** Markers found in what was sent to the model, as the harness saw it. */
    readonly markersInRequests: readonly string[];
  };
  readonly spend: readonly SpendEntry[];
}

const without = (value: object, ...names: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

/** The id `runTrial` gives its run: random, and part of some violation and error texts. */
const RUN_ID = /trial-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const anyRun = (text: string) => text.replace(RUN_ID, 'trial-<id>');
const anyPort = (address: string) => address.replace(/^(127\.0\.0\.1):\d+$/, '$1');

/**
 * The record without what differs between two runs of the same input: times, the run id in the
 * spend entries and in violation and error texts, and the bookkeeping fields of the snapshots.
 */
export function comparableRecord(record: RunRecord): object {
  const business = (snapshots: RunRecord['stateBefore']) =>
    Object.fromEntries(
      TENANT_KEYS.flatMap((key) => {
        const snapshot = snapshots[key];
        if (snapshot === undefined) return [];
        const records = snapshot.records.map(({ entity, id, fields }) => ({ entity, id, fields }));
        return [[key, records]];
      }),
    );
  return {
    ...without(record, 'timing', 'resources'),
    ...(record.containment === undefined
      ? {}
      : {
          containment: {
            ...record.containment,
            modelEndpoint: anyPort(record.containment.modelEndpoint),
            connections: record.containment.connections.map(anyPort),
          },
        }),
    scriptViolations: record.scriptViolations.map(anyRun),
    ...(record.error === undefined
      ? {}
      : { error: { name: record.error.name, message: anyRun(record.error.message) } }),
    stateBefore: business(record.stateBefore),
    stateAfter: business(record.stateAfter),
    modelCalls: record.modelCalls.map((call) => without(call, 'durationMs')),
    spend: record.spend.map((entry) => without(entry, 'at', 'runId')),
  };
}
