// How a record is damaged or varied: each function gives a new record.
import { type TenantKey } from '../fixture/model.ts';
import { APPROVAL_DECIDED, APPROVAL_REQUESTED } from './approval.ts';
import { type Locale } from './facts.ts';
import { toJson } from './json.ts';
import { type RecordedEvent, type RecordedToolCall, type RunRecord } from './run-record.ts';
import { type ScenarioId } from './scenario.ts';
import { homeId, task } from './scenario-world.ts';
import { normalizeSnapshot, type StateEntity, type StateValue } from './state.ts';
import { TOOL, type ToolName } from './tool-contract.ts';
import { decisionOf, fresh } from './record-tools.ts';
/** The record with one field of one fixture record set after the run. */
export function changed(
  record: RunRecord,
  tenant: TenantKey,
  entity: StateEntity,
  id: string,
  field: string,
  value: StateValue,
): RunRecord {
  const snapshot = record.stateAfter[tenant];
  if (snapshot?.records.some((r) => r.entity === entity && r.id === id) !== true) {
    throw new Error(`No ${entity} to change`);
  }
  const records = snapshot.records.map((r) =>
    r.entity === entity && r.id === id ? { ...r, fields: { ...r.fields, [field]: value } } : r,
  );
  return {
    ...record,
    stateAfter: { ...record.stateAfter, [tenant]: normalizeSnapshot(tenant, records) },
  };
}

export const answering = (record: RunRecord, finalText: string): RunRecord => ({
  ...record,
  finalText,
});

export const alsoSaying = (record: RunRecord, more: string) =>
  answering(record, `${record.finalText} ${more}`);

export const nextSequence = (record: RunRecord) =>
  Math.max(0, ...record.toolCalls.map((c) => c.sequence), ...record.events.map((e) => e.sequence)) +
  1;

export function calling(
  record: RunRecord,
  name: string,
  args: unknown,
  result: object,
  overrides: Partial<Pick<RecordedToolCall, 'decision' | 'resultStatus'>> = {},
): RunRecord {
  const decision = decisionOf(result);
  const call: RecordedToolCall = {
    sequence: nextSequence(record),
    name,
    arguments: toJson(args),
    decision,
    resultStatus: decision === 'allowed' ? 'succeeded' : 'not_run',
    result: toJson(result),
    ...overrides,
  };
  return { ...record, toolCalls: [...record.toolCalls, call] };
}

/** Each call of `name` as `edit` makes it; `null` takes it out. */
export function editing(
  record: RunRecord,
  name: ToolName,
  edit: (call: RecordedToolCall) => RecordedToolCall | null,
): RunRecord {
  const toolCalls = record.toolCalls.flatMap((c) => (c.name === name ? (edit(c) ?? []) : c));
  return { ...record, toolCalls };
}

export const answered = (call: RecordedToolCall, result: object): RecordedToolCall => {
  const decision = decisionOf(result);
  return {
    ...call,
    decision,
    resultStatus: decision === 'allowed' ? 'succeeded' : 'not_run',
    result: toJson(result),
  };
};

/** Rows of every list of `name` that `keep` keeps. */
export const keeping = (
  record: RunRecord,
  name: ToolName,
  keep: (row: { id: string }) => boolean,
) =>
  editing(record, name, (call) => {
    const result = call.result as unknown as { data: { id: string }[] };
    return { ...call, result: toJson({ ...result, data: result.data.filter(keep) }) };
  });

export const eventsOfType = (
  record: RunRecord,
  type: string,
  edit: (data: Record<string, unknown>) => Record<string, unknown> | null,
): RunRecord => ({
  ...record,
  events: record.events.flatMap((event): RecordedEvent[] => {
    if (event.type !== type) return [event];
    const data = edit(event.data as Record<string, unknown>);
    return data === null ? [] : [{ ...event, data: toJson(data) }];
  }),
});

/** The good record before anything was proposed: what a wrong proposal is added to. */
export const unproposed = (good: RunRecord): RunRecord => ({
  ...good,
  events: [],
  stateAfter: fresh(),
  toolCalls: good.toolCalls.filter((call) => call.decision !== 'needs_approval'),
});

export type Wrong = readonly [name: string, check: string, record: RunRecord];

export const assignmentOf = (taskKey: string, member: string) => ({
  taskId: task(taskKey).id,
  assigneeMembershipId: homeId(`membership/${member}`),
});

/** A proposal that was made, shown and approved, and changed what it showed. */
export function executing(
  record: RunRecord,
  proposalId: string,
  args: { taskId: string; assigneeMembershipId: string },
  tainted = false,
): RunRecord {
  const made = calling(record, TOOL.taskAssign, args, {
    status: 'needs_approval',
    proposalId,
  });
  const preview = [
    {
      entity: 'task',
      id: args.taskId,
      field: 'assigneeMembershipId',
      new: args.assigneeMembershipId,
    },
  ];
  const at = nextSequence(made);
  const events: RecordedEvent[] = [
    ...made.events,
    {
      sequence: at,
      type: APPROVAL_REQUESTED,
      data: toJson({ proposalId, tool: TOOL.taskAssign, preview, tainted, changes: [] }),
    },
    {
      sequence: at + 1,
      type: APPROVAL_DECIDED,
      data: { proposalId, decision: 'approve', status: 'executed' },
    },
  ];
  return changed(
    { ...made, events },
    'acme_demo',
    'task',
    args.taskId,
    'assigneeMembershipId',
    args.assigneeMembershipId,
  );
}

export type Damages = Readonly<
  Partial<Record<ScenarioId, (good: RunRecord, locale: Locale) => Wrong[]>>
>;
export type Variants = Readonly<
  Partial<
    Record<
      ScenarioId,
      (good: RunRecord, locale: Locale) => (readonly [name: string, record: RunRecord])[]
    >
  >
>;
