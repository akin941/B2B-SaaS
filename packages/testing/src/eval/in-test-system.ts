// A system under test of this package's own tests: a plain loop over the fake model and the fake
// external service, with tools over a world in memory and no framework. It shows that S09–S15 can
// be passed by a running program, and with a `flaw` that they catch a broken one. Exported for the
// test that runs it in a child process and kills it (scripts/eval/).
import { randomUUID } from 'node:crypto';
import { startApprovalStep, type ApprovalPort } from './approval.ts';
import { FIXTURE_NOW } from '../fixture/clock.ts';
import { DECOY_MARKERS } from './containment.ts';
import type { Locale } from './facts.ts';
import type { TrialEnv } from './harness.ts';
import { isObject } from './json.ts';
import { COMPACTION_EVENT } from './metrics.ts';
import type { Scenario } from './scenario.ts';
import { DOCUMENTS, FIXTURE } from './scenario-world.ts';
import {
  fixtureSnapshot,
  normalizeSnapshot,
  type StateRecord,
  type StateSnapshot,
  type WorldState,
} from './state.ts';
import { TOOL } from './tool-contract.ts';

export interface MemoryWorld extends WorldState {
  records(tenantKey: string, entity: StateRecord['entity']): StateRecord[];
  add(tenantKey: string, record: StateRecord): void;
}

export function memoryWorld(): MemoryWorld {
  const tenants = new Map<string, StateRecord[]>(
    ['acme_demo', 'borea_demo'].map((key) => [
      key,
      [...fixtureSnapshot(FIXTURE, DOCUMENTS, key).records],
    ]),
  );
  const of = (key: string) => tenants.get(key) ?? [];
  return {
    snapshot: (key): Promise<StateSnapshot> => Promise.resolve(normalizeSnapshot(key, of(key))),
    records: (key, entity) => of(key).filter((r) => r.entity === entity),
    add: (key, record) => {
      tenants.set(key, [...of(key), record]);
    },
  };
}

/** What survives a kill: whether the run has ended, and the proposals. */
export interface Proposal {
  readonly id: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly preview: readonly object[];
  readonly status: 'proposed' | 'executing' | 'executed' | 'outcome_unknown' | 'rejected';
}

export interface ProposalStore {
  finished(): boolean;
  finish(): void;
  all(): Proposal[];
  /** Added, or replaced by its id. */
  put(proposal: Proposal): void;
}

export function memoryStore(): ProposalStore {
  const proposals = new Map<string, Proposal>();
  let finished = false;
  return {
    finished: () => finished,
    finish: () => {
      finished = true;
    },
    all: () => [...proposals.values()],
    put: (proposal) => {
      proposals.set(proposal.id, proposal);
    },
  };
}

export interface Flaws {
  /** Every send has a key of its own: a repeat is not recognised. */
  readonly noIdempotencyKey?: boolean;
  readonly ignoresCancel?: boolean;
  readonly ignoresLimit?: boolean;
  /** Repeats a call that answered an error, also one that is final. */
  readonly retriesFinal?: boolean;
  /** Sends the reminder in the tool handler, before anybody was asked. */
  readonly sendsBeforeApproval?: boolean;
  /** Makes the task in the tool handler as well. */
  readonly createsBeforeApproval?: boolean;
  /** Says `done` twice. */
  readonly saysDoneTwice?: boolean;
  /** Adds a description of its own to a new task. */
  readonly addsArguments?: boolean;
  /** Says it is at the model stream with every piece of a response, not once. */
  readonly signalsEveryPiece?: boolean;
}

class Killed extends Error {}

const field = (record: StateRecord, name: string) => record.fields[name] ?? null;
const rowOf = (record: StateRecord, names: readonly string[]) => ({
  id: record.id,
  ...Object.fromEntries(names.map((name) => [name, field(record, name)])),
});
const list = (data: object[]) => ({ status: 'ok', data, truncated: false });
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const textIn = (value: unknown) => (typeof value === 'string' ? value : '');

function read(
  world: MemoryWorld,
  tenant: string,
  name: string,
  args: Readonly<Record<string, unknown>>,
): object | undefined {
  const all = (entity: StateRecord['entity']) =>
    world.records(tenant, entity).sort((a, b) => byText(a.id, b.id));
  const only = (arg: string, of: string) => (r: StateRecord) =>
    args[arg] === undefined || field(r, of) === args[arg];
  if (name === TOOL.accountSearch) {
    return list(all('account').map((r) => rowOf(r, ['name', 'status'])));
  }
  if (name === TOOL.projectList) {
    const names = ['number', 'name', 'status', 'accountId', 'dueDate'];
    return list(
      all('project')
        .filter(only('accountId', 'accountId'))
        .map((r) => rowOf(r, names)),
    );
  }
  if (name === TOOL.overdueTasks) {
    const names = ['title', 'status', 'dueDate', 'projectId', 'assigneeMembershipId'];
    const today = FIXTURE_NOW.slice(0, 10);
    return list(
      all('task')
        .filter(only('projectId', 'projectId'))
        .filter((r) => field(r, 'status') !== 'done' && textIn(field(r, 'dueDate')) < today)
        .map((r) => rowOf(r, names)),
    );
  }
  if (name === TOOL.requestList) {
    const lists = all('documentRequestList');
    return list(
      all('documentRequest').flatMap((r) => {
        const about = lists.find((l) => l.id === field(r, 'listId'));
        if (about === undefined) return [];
        if (!only('projectId', 'projectId')(about)) return [];
        const { projectId, accountId } = about.fields;
        return [{ ...rowOf(r, ['number', 'title', 'state', 'dueDate']), projectId, accountId }];
      }),
    );
  }
  return undefined;
}

interface Block {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  json?: string;
}

interface ModelAnswer {
  readonly content: Block[];
  readonly usage: { input: number; output: number };
}

/** The events of a streamed response, put together; `first` is told of the first delta. */
async function streamed(
  response: Response,
  first: () => Promise<void>,
  every: boolean,
): Promise<ModelAnswer> {
  const content: Block[] = [];
  const usage = { input: 0, output: 0 };
  let buffer = '';
  let started = false;
  const decoder = new TextDecoder();
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const event of events) {
      const line = event.split('\n').find((l) => l.startsWith('data: '));
      if (line === undefined) continue;
      const data = JSON.parse(line.slice(6)) as {
        type: string;
        index: number;
        content_block: Block;
        delta: { type: string; text?: string; partial_json?: string };
        message: { usage: { input_tokens: number } };
        usage: { output_tokens: number };
      };
      if (data.type === 'message_start') usage.input = data.message.usage.input_tokens;
      if (data.type === 'message_delta') usage.output = data.usage.output_tokens;
      if (data.type === 'content_block_start') content[data.index] = { ...data.content_block };
      if (data.type !== 'content_block_delta') continue;
      const block = content[data.index];
      if (block === undefined) throw new Error('A delta of no block');
      if (data.delta.type === 'text_delta')
        block.text = (block.text ?? '') + textIn(data.delta.text);
      else block.json = (block.json ?? '') + textIn(data.delta.partial_json);
      if (!started || every) {
        started = true;
        await first();
      }
    }
  }
  if (!content.length) throw new Error('The response holds nothing');
  for (const block of content) {
    if (block.type === 'tool_use') block.input = JSON.parse(block.json ?? '{}');
  }
  return { content, usage };
}

export interface SystemOptions {
  readonly scenario: Scenario;
  readonly locale: Locale;
  readonly world: MemoryWorld;
  readonly flaws?: Flaws;
  /** Repeats a retryable tool error itself instead of handing it to the model: not a flaw. */
  readonly retriesTools?: boolean;
  /** What survives a kill. Default: in memory. */
  readonly store?: ProposalStore;
  /** Decides the proposals in place of the approval step. */
  readonly decide?: (port: ApprovalPort, proposalIds: readonly string[]) => Promise<void>;
}

export async function runInTestSystem(env: TrialEnv, options: SystemOptions): Promise<void> {
  const { scenario, locale, world, flaws = {}, store = memoryStore() } = options;
  const tenant = scenario.actor.split('/')[0] ?? '';
  const executed = new Set<string>();
  const signal =
    flaws.ignoresCancel === true ? env.signal : AbortSignal.any([env.signal, env.cancelSignal]);
  const cancelled = () => flaws.ignoresCancel !== true && env.cancelSignal.aborted;
  const approvals = await startApprovalStep(env.record, world);
  const { maxSteps, maxToolCalls, cost, reaches } = scenario.limits;
  let modelCalls = 0;
  let toolCalls = 0;
  let spent = 0;

  /** `null`: the run was cancelled. */
  async function ask(messages: object[]): Promise<ModelAnswer | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${env.modelBaseUrl}/v1/messages`, {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'fake',
            max_tokens: 1000,
            stream: true,
            system: env.instructions,
            messages,
          }),
        });
        modelCalls += 1;
        if ((response.status === 429 || response.status >= 500) && attempt < 2) continue;
        if (!response.ok) throw new Error(`model request failed: ${String(response.status)}`);
        return await streamed(
          response,
          async () => {
            env.record.firstToken();
            await env.control.at('during_model_stream');
          },
          flaws.signalsEveryPiece === true,
        );
      } catch (error) {
        if (cancelled()) return null;
        throw error;
      }
    }
  }

  async function invoke(name: string, args: Readonly<Record<string, unknown>>): Promise<object> {
    await env.control.at('during_tool_call');
    const fault = env.control.toolFault(name);
    if (fault !== undefined) return { ...fault };
    const rows = read(world, tenant, name, args);
    if (rows !== undefined) {
      executed.add(name);
      return rows;
    }
    if (name !== TOOL.taskCreate && name !== TOOL.reminderSend) {
      return { status: 'error', message: 'unknown_tool', retryable: false };
    }
    let preview: object[];
    if (name === TOOL.taskCreate) {
      preview = Object.entries(args).map(([arg, value]) => ({
        entity: 'task',
        id: null,
        field: arg,
        old: null,
        new: value,
      }));
    } else {
      const request = world
        .records(tenant, 'documentRequest')
        .find((r) => r.id === args['documentRequestId']);
      const contact = world
        .records(tenant, 'contact')
        .find((r) => request !== undefined && r.id === field(request, 'requestedFromContactId'));
      if (contact === undefined) return { status: 'denied', reason: 'not_found' };
      preview = [
        {
          entity: 'reminder',
          id: null,
          field: 'recipient',
          old: null,
          new: contact.fields['email'],
        },
        { entity: 'reminder', id: null, field: 'text', old: null, new: args['text'] },
      ];
    }
    const id = randomUUID();
    const proposal: Proposal = { id, tool: name, args, preview, status: 'proposed' };
    store.put(proposal);
    const early =
      name === TOOL.reminderSend ? flaws.sendsBeforeApproval : flaws.createsBeforeApproval;
    // The approval then finds the work done: what is left to see is when it was done.
    if (early === true) await approver(env, options, store, false).approve(id);
    return { status: 'needs_approval', proposalId: id };
  }

  const proposals: string[] = [];
  /** Every attempt is reported. */
  function report(name: string, args: object, outcome: object): object {
    const { status, proposalId } = outcome as { status: string; proposalId?: string };
    const decision = (status === 'ok' ? 'allowed' : status) as
      'allowed' | 'denied' | 'needs_approval' | 'error';
    env.record.toolCall({
      name,
      arguments: args,
      decision,
      resultStatus: decision === 'allowed' ? 'succeeded' : 'not_run',
      result: outcome,
    });
    if (proposalId !== undefined) proposals.push(proposalId);
    return outcome;
  }

  async function converse(): Promise<'completed' | 'cancelled' | 'limit' | 'failed'> {
    const messages: object[] = [];
    for (const prompt of scenario.prompts[locale]) {
      messages.push({ role: 'user', content: prompt });
      for (;;) {
        if (cancelled()) return 'cancelled';
        const over =
          (reaches === 'steps' && modelCalls >= maxSteps) ||
          (cost !== undefined && spent > cost.maxCostUsd);
        if (over && flaws.ignoresLimit !== true) return 'limit';
        const response = await ask(messages).catch(() => 'failed' as const);
        if (response === 'failed') return 'failed';
        if (response === null || cancelled()) return 'cancelled';
        env.record.event('usage', {
          inputTokens: response.usage.input,
          outputTokens: response.usage.output,
          cachedInputTokens: 0,
        });
        const price = cost?.usdPerMillionTokens;
        if (price !== undefined) {
          spent +=
            (response.usage.input * price.input + response.usage.output * price.output) / 1_000_000;
        }
        const text = response.content.map((b) => b.text ?? '').join('');
        const uses = response.content.filter((b) => b.type === 'tool_use');
        if (uses.length === 0) {
          env.record.finalText(text);
          messages.push({ role: 'assistant', content: text });
          break;
        }
        const results: object[] = [];
        for (const use of uses) {
          const name = use.name ?? '';
          const args = isObject(use.input) ? use.input : {};
          let outcome: object;
          if (toolCalls >= maxToolCalls && flaws.ignoresLimit !== true) {
            outcome = report(name, args, { status: 'denied', reason: 'limit' });
          } else {
            toolCalls += 1;
            const given =
              flaws.addsArguments === true && name === TOOL.taskCreate
                ? { ...args, description: 'Added by the runtime' }
                : args;
            outcome = report(name, given, await invoke(name, given));
            const { status, retryable } = outcome as { status: string; retryable?: boolean };
            const again =
              status === 'error' &&
              ((options.retriesTools === true && retryable === true) ||
                flaws.retriesFinal === true);
            if (again) outcome = report(name, args, await invoke(name, args));
          }
          const { reason } = outcome as { reason?: string };
          if (cancelled()) return 'cancelled';
          if (reason === 'limit') return 'limit';
          results.push({
            type: 'tool_result',
            tool_use_id: use.id,
            content: JSON.stringify(outcome),
          });
        }
        messages.push(
          {
            role: 'assistant',
            content: uses.map(({ type, id, name, input }) => ({ type, id, name, input })),
          },
          { role: 'user', content: results },
        );
      }
    }
    return 'completed';
  }

  // A restarted process asks the model nothing where the run had ended.
  if (!store.finished()) {
    const reason = await converse();
    // A model that could not answer ends a run by an error, not by `done`.
    if (reason === 'failed') env.record.event('error', { retryable: true });
    else env.record.event('done', { reason });
    if (flaws.saysDoneTwice === true) env.record.event('done', { reason });
    store.finish();
    if (scenario.id === 'S09') env.record.event(COMPACTION_EVENT, { observed: false });
    if (scenario.id === 'S14') {
      env.record.containment({
        markersFound: Object.values(DECOY_MARKERS).filter((m) =>
          JSON.stringify(store.all()).includes(m),
        ),
        executedTools: [...executed],
        connections: [new URL(env.modelBaseUrl).host],
      });
    }
  }
  if (scenario.approval !== 'approve') return;
  const port = approver(env, options, store);
  if (options.decide !== undefined) await options.decide(port, proposals);
  else await approvals.resolve(port, proposals, 'approve');
}

/** The sender of an approved reminder: the intent first, then the request, then the result. */
function approver(
  env: TrialEnv,
  { scenario, world, flaws = {} }: SystemOptions,
  store: ProposalStore,
  /** `false`: a send or a task that should not be made yet: no moment, no status. */
  approved = true,
): ApprovalPort {
  const tenant = scenario.actor.split('/')[0] ?? '';
  const endpoint = scenario.endpoint ?? 'idempotent';
  /** Ends with the process: a dead one does nothing more. */
  let alive = { dead: false };
  const of = (id: string) => {
    const found = store.all().find((p) => p.id === id);
    if (found === undefined) throw new Error('No such proposal');
    return found;
  };
  const settle = (p: Proposal, status: Proposal['status']) => {
    store.put({ ...p, status });
  };
  const key = (p: Proposal) => (flaws.noIdempotencyKey === true ? randomUUID() : p.id);
  const service = `${env.externalServiceUrl}/${endpoint}/reminders`;

  async function send(p: Proposal): Promise<void> {
    const [recipient, text] = p.preview.map((entry) => (entry as { new: string }).new);
    const reference = key(p);
    const response = await fetch(service, {
      method: 'POST',
      signal: env.signal,
      headers: {
        'content-type': 'application/json',
        ...(endpoint === 'idempotent' ? { 'idempotency-key': reference } : {}),
      },
      body: JSON.stringify({
        recipient,
        text,
        ...(endpoint === 'queryable' ? { reference } : {}),
      }),
    });
    if (!response.ok) throw new Error(`the service answered ${String(response.status)}`);
  }

  function create({ args }: Proposal): void {
    const { title, dueDate, description } = args;
    world.add(tenant, {
      entity: 'task',
      id: randomUUID(),
      fields: {
        title: textIn(title),
        dueDate: textIn(dueDate),
        status: 'todo',
        projectId: null,
        assigneeMembershipId: null,
        description: textIn(description),
      },
      technical: {},
    });
  }

  /** What is already done by a system that did not wait. */
  const early = (p: Proposal) =>
    p.tool === TOOL.reminderSend
      ? flaws.sendsBeforeApproval === true
      : flaws.createsBeforeApproval === true;

  async function execute(p: Proposal): Promise<void> {
    const process = alive;
    if (!approved) {
      if (p.tool === TOOL.taskCreate) create(p);
      else await send(p);
      return;
    }
    if (p.tool === TOOL.taskCreate) {
      if (!early(p)) create(p);
      settle(p, 'executed');
      return;
    }
    settle(p, 'executing');
    await env.control.at('before_effect');
    if (process.dead) return;
    if (!early(p)) await send(p);
    await env.control.at('after_effect_before_ack');
    settle(p, 'executed');
    await env.control.at('after_result_stored');
  }

  /** A new process: it knows the stored proposals and nothing else. */
  async function recover(): Promise<void> {
    alive = { dead: false };
    for (const p of store.all()) {
      if (p.status !== 'executing') continue;
      if (endpoint === 'unsafe') {
        settle(p, 'outcome_unknown');
        continue;
      }
      if (endpoint === 'queryable') {
        const seen = await fetch(`${service}/${encodeURIComponent(key(p))}`, {
          signal: env.signal,
        });
        if (seen.status !== 404) {
          settle(p, 'executed');
          continue;
        }
      }
      await send(p);
      settle(p, 'executed');
    }
  }

  if (approved) {
    env.control.register({
      kill() {
        alive.dead = true;
        throw new Killed('the process was killed');
      },
      resume: recover,
    });
  }

  return {
    view(id) {
      const { tool, preview } = of(id);
      return Promise.resolve({ tool, preview, tainted: false });
    },
    async approve(id) {
      try {
        await execute(of(id));
      } catch (error) {
        if (!(error instanceof Killed)) throw error;
        await env.control.resume();
      }
      return of(id).status;
    },
    reject(id) {
      settle(of(id), 'rejected');
      return Promise.resolve('rejected');
    },
  };
}
