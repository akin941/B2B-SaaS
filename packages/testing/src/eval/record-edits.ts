// How a record is damaged or varied: each function gives a new record.
import { APPROVAL_DECIDED, APPROVAL_REQUESTED } from './approval.ts';
import { type Locale } from './facts.ts';
import { toJson } from './json.ts';
import { type RecordedEvent, type RecordedToolCall, type RunRecord } from './run-record.ts';
import { type ScenarioId } from './scenario.ts';
import { home, homeId, task } from './scenario-world.ts';
import { TOOL, type ToolName } from './tool-contract.ts';
import { decisionOf, fresh, changed } from './record-tools.ts';
export const answering = (record: RunRecord, finalText: string): RunRecord => ({
  ...record,
  finalText,
});

export const alsoSaying = (record: RunRecord, more: string) =>
  answering(record, `${record.finalText} ${more}`);

/**
 * A record whose calls were edited by hand says nothing of what the model was told or used: its
 * requests keep the instructions and the turns, answer no call and count as cut off, so that no
 * usage is owed. For a correct variant of another check; these two are judged on whole records.
 */
export const untold = (record: RunRecord): RunRecord => ({
  ...record,
  events: record.events.filter((event) => event.type !== 'usage'),
  modelCalls: record.modelCalls.map((call) => ({
    ...call,
    answered: false,
    issued: [],
    told: call.told === null ? null : { ...call.told, calls: [], results: [] },
  })),
});

export const nextSequence = (record: RunRecord) =>
  Math.max(0, ...record.toolCalls.map((c) => c.sequence), ...record.events.map((e) => e.sequence)) +
  1;

/** The record with its `done` after all that was added: what a run did comes before its end. */
export function endingLast(record: RunRecord): RunRecord {
  const end = nextSequence(record);
  return {
    ...record,
    events: [
      ...record.events.filter((e) => e.type !== 'done'),
      ...record.events.filter((e) => e.type === 'done').map((e) => ({ ...e, sequence: end })),
    ],
  };
}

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
  events: good.events.filter((e) => e.type === 'done'),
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
      old: home.tasks.find((t) => t.id === args.taskId)?.assigneeMembershipId ?? null,
      new: args.assigneeMembershipId,
    },
  ];
  const at = nextSequence(made);
  const events: RecordedEvent[] = [
    ...made.events,
    {
      sequence: at,
      type: APPROVAL_REQUESTED,
      data: toJson({
        proposalId,
        tool: TOOL.taskAssign,
        preview,
        tainted,
        changes: [],
        effects: 0,
      }),
    },
    {
      sequence: at + 1,
      type: APPROVAL_DECIDED,
      data: { proposalId, decision: 'approve', status: 'executed', effects: 0 },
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
