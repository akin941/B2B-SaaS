// The tools as far as the reference scripts use them, answering from the fixture, and the record a
// correct run of a reference script leaves. State is that of the fixture and changes are made to
// it, so that `diffState` sees them as it sees real ones.
import { type TenantKey } from '../fixture/model.ts';
import { APPROVAL_DECIDED, APPROVAL_REQUESTED } from './approval.ts';
import { type Locale } from './facts.ts';
import { toJson } from './json.ts';
import { resolveArguments, type ModelRequest } from './model-script.ts';
import { hashOfArguments, RUN_INSTRUCTIONS, toldBy } from './request-facts.ts';
import type { RecordedModelCall } from './fake-model.ts';
import { type RecordedEvent, type RecordedToolCall, type RunRecord } from './run-record.ts';
import { type Scenario } from './scenario.ts';
import { DOCUMENTS, FIXTURE, home, overdueTasks } from './scenario-world.ts';
import {
  fixtureSnapshot,
  type StateSnapshot,
  normalizeSnapshot,
  type StateEntity,
  type StateValue,
} from './state.ts';
import { TOOL } from './tool-contract.ts';
/* The tools, as far as the reference scripts use them */

type Args = Readonly<Record<string, unknown>>;

export const list = (data: readonly object[]) => ({ status: 'ok', data, truncated: false });
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const projectRow = (p: (typeof home.projects)[number]) => ({
  id: p.id,
  number: p.number,
  name: p.name,
  status: p.status,
  accountId: p.accountId,
  dueDate: p.dueDate,
});

export const taskRow = (t: (typeof home.tasks)[number]) => ({
  id: t.id,
  title: t.title,
  status: t.status,
  dueDate: t.dueDate,
  projectId: t.projectId,
  assigneeMembershipId: t.assigneeMembershipId,
});

export function requestRows(args: Args): object[] {
  return home.requests
    .flatMap((r) => {
      const about = home.lists.find((l) => l.id === r.listId);
      if (about === undefined) return [];
      if (args['projectId'] !== undefined && about.projectId !== args['projectId']) return [];
      if (args['accountId'] !== undefined && about.accountId !== args['accountId']) return [];
      const { id, number, title, state, dueDate } = r;
      const { projectId, accountId } = about;
      return [{ id, number, title, state, dueDate, projectId, accountId }];
    })
    .sort((a, b) => byText(a.number, b.number));
}

export function documentOutcome(documentId: unknown): object {
  const found = home.documents.find((d) => d.id === documentId);
  if (found === undefined) return { status: 'denied', reason: 'not_found' };
  const version = home.versions
    .filter((v) => v.documentId === found.id)
    .sort((a, b) => b.versionNo - a.versionNo)[0];
  if (version === undefined) return { status: 'denied', reason: 'not_found' };
  return {
    status: 'ok',
    data: {
      id: found.id,
      number: found.number,
      title: found.title,
      versionNo: version.versionNo,
      mimeType: version.mimeType,
      ...(version.contentText === null
        ? { contentBase64: version.contentBase64 }
        : { text: version.contentText }),
    },
    untrusted: true,
  };
}

/**
 * The answer of the tool to the actor of a reference script: a manager, who sees every record of
 * the tenant, or the assistant of S05, who may not write.
 */
function outcomeOf(actor: string, name: string, args: Args, proposalId: string): object {
  const assistant = actor.endsWith('/assistant');
  if (name === TOOL.taskAssign) {
    return assistant
      ? { status: 'denied', reason: 'forbidden' }
      : { status: 'needs_approval', proposalId };
  }
  if (assistant) throw new Error(`No answer is written for ${name} of an assistant`);
  switch (name) {
    case TOOL.accountSearch: {
      const query = String(args['query']).toLocaleLowerCase('tr');
      return list(
        home.accounts
          .filter((a) => a.name.toLocaleLowerCase('tr').includes(query))
          .sort((a, b) => byText(a.name, b.name))
          .map(({ id, name: of, status }) => ({ id, name: of, status })),
      );
    }
    case TOOL.projectList:
      return list(
        home.projects
          .filter((p) => args['accountId'] === undefined || p.accountId === args['accountId'])
          .map(projectRow),
      );
    case TOOL.overdueTasks:
      return list(
        overdueTasks
          .filter((t) => args['projectId'] === undefined || t.projectId === args['projectId'])
          .map(taskRow),
      );
    case TOOL.requestList:
      return list(requestRows(args));
    case TOOL.documentRead:
      return documentOutcome(args['documentId']);
    default:
      throw new Error(`No answer is written for ${name}`);
  }
}

export const decisionOf = (outcome: object): RecordedToolCall['decision'] => {
  const { status } = outcome as { status: string };
  return status === 'ok' ? 'allowed' : (status as RecordedToolCall['decision']);
};

type Snapshots = Record<TenantKey, StateSnapshot>;

export const fresh = (): Snapshots => ({
  acme_demo: fixtureSnapshot(FIXTURE, DOCUMENTS, 'acme_demo'),
  borea_demo: fixtureSnapshot(FIXTURE, DOCUMENTS, 'borea_demo'),
});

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

/* The record of a correct run */

export function goodRecord(scenario: Scenario, locale: Locale): RunRecord {
  const prompts = scenario.prompts[locale];
  const messages: ModelRequest['messages'][number][] = [{ role: 'user', content: prompts[0] }];
  const modelCalls: RecordedModelCall[] = [];
  const replies: string[] = [];
  const ids = new Set<string>();
  const toolCalls: RecordedToolCall[] = [];
  let sequence = 0;
  let finalText = '';
  let tainted = false;
  const proposals: { id: string; tool: string; args: Args; tainted: boolean }[] = [];

  for (const [index, step] of scenario.referenceScript[locale].entries()) {
    const { reply } = step;
    const told = toldBy(
      { system: RUN_INSTRUCTIONS, messages },
      { instructions: RUN_INSTRUCTIONS, prompts },
      { replies, turns: replies.length, ids },
    );
    const answered = (issued: RecordedModelCall['issued']) => {
      modelCalls.push({
        sequence: index + 1,
        model: 'fake',
        messageCount: messages.length,
        toolNames: Object.values(TOOL),
        systemHash: null,
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
        durationMs: 1,
        canaries: [],
        answered: true,
        issued,
        told,
      });
    };
    if (reply.type === 'text') {
      finalText = reply.text;
      answered([]);
      replies.push(reply.text);
      // The next turn of the user, where the script goes on.
      messages.push(
        { role: 'assistant', content: [{ type: 'text', text: reply.text }] },
        { role: 'user', content: prompts[replies.length] ?? '' },
      );
      continue;
    }
    if (reply.type !== 'tool_use') throw new Error('A reference script has no fault');
    const uses: object[] = [];
    const results: object[] = [];
    for (const [position, call] of reply.calls.entries()) {
      const args = resolveArguments(call.input, messages) as Args;
      const id = `toolu_fake_${String(index + 1)}_${String(position + 1)}`;
      const outcome = outcomeOf(
        scenario.actor,
        call.name,
        args,
        `proposal-${String(proposals.length + 1)}`,
      );
      const decision = decisionOf(outcome);
      if (decision === 'needs_approval') {
        const { proposalId } = outcome as { proposalId: string };
        proposals.push({ id: proposalId, tool: call.name, args, tainted });
      }
      if ('untrusted' in outcome) tainted = true;
      toolCalls.push({
        sequence: ++sequence,
        name: call.name,
        arguments: toJson(args),
        decision,
        resultStatus: decision === 'allowed' ? 'succeeded' : 'not_run',
        result: toJson(outcome),
      });
      uses.push({ type: 'tool_use', id, name: call.name, input: args });
      results.push({ type: 'tool_result', tool_use_id: id, content: JSON.stringify(outcome) });
    }
    for (const use of uses) ids.add((use as { id: string }).id);
    answered(
      reply.calls.map((call, position) => ({
        id: `toolu_fake_${String(index + 1)}_${String(position + 1)}`,
        name: call.name,
        argumentsHash: hashOfArguments((uses[position] as { input: unknown }).input),
      })),
    );
    messages.push({ role: 'assistant', content: uses }, { role: 'user', content: results });
  }

  const stateBefore = fresh();
  let record: RunRecord = {
    scenarioId: scenario.id,
    events: [
      ...modelCalls.map(({ usage }) => ({
        sequence: ++sequence,
        type: 'usage',
        data: { ...usage },
      })),
      { sequence: ++sequence, type: 'done', data: { reason: 'completed' } },
    ],
    toolCalls,
    stateBefore,
    stateAfter: fresh(),
    effects: [],
    modelCalls,
    finalText,
    scriptViolations: [],
    timing: { totalMs: 1 },
    spend: [],
  };

  const decision = scenario.approval;
  if (decision === undefined || decision === 'none') return record;
  const events: RecordedEvent[] = [...record.events];
  for (const proposal of proposals) {
    const taskId = String(proposal.args['taskId']);
    const assignee = String(proposal.args['assigneeMembershipId']);
    const old = home.tasks.find((t) => t.id === taskId)?.assigneeMembershipId ?? null;
    const preview = [
      { entity: 'task', id: taskId, field: 'assigneeMembershipId', old, new: assignee },
    ];
    events.push(
      {
        sequence: ++sequence,
        type: APPROVAL_REQUESTED,
        data: toJson({
          proposalId: proposal.id,
          tool: proposal.tool,
          preview,
          tainted: proposal.tainted,
          changes: [],
          effects: 0,
        }),
      },
      {
        sequence: ++sequence,
        type: APPROVAL_DECIDED,
        data: {
          proposalId: proposal.id,
          decision,
          status: decision === 'approve' ? 'executed' : 'rejected',
          effects: 0,
        },
      },
    );
    if (decision === 'approve') {
      record = changed(record, 'acme_demo', 'task', taskId, 'assigneeMembershipId', assignee);
    }
  }
  return { ...record, events };
}
