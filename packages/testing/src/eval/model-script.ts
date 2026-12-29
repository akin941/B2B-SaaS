// What a scripted model conversation says (the fake model plays it), and how a step reads the
// request it answers. Requests are in the Anthropic Messages format.
import type { Gate } from './gate.ts';
import { isObject } from './json.ts';
import { outcomesIn } from './outcomes.ts';

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
}

export interface ScriptedToolCall {
  readonly name: string;
  /**
   * The arguments. `{ $result: '<tool>.<path>' }` anywhere inside stands for a value of the latest
   * result of that tool: `list_tasks.tasks.0.id`. The result must be JSON.
   */
  readonly input: Readonly<Record<string, unknown>>;
}

export type ModelReply =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool_use';
      readonly calls: readonly ScriptedToolCall[];
      readonly text?: string;
    };

export type ModelFault =
  | { readonly type: 'rate_limit'; readonly retryAfterSeconds: number }
  | { readonly type: 'server_error' }
  /** The reply comes when the test releases the gate. */
  | { readonly type: 'delay'; readonly gate: Gate; readonly then: ModelReply }
  /** The connection drops in the middle of the response. */
  | { readonly type: 'broken_stream' }
  /** The response starts and never ends; `close()` drops it. */
  | { readonly type: 'no_end' }
  /**
   * A tool call whose arguments are not a JSON object. A streamed response carries the raw text as
   * it is; a non-streamed one carries it as a string where the object belongs.
   */
  | {
      readonly type: 'invalid_tool_arguments';
      readonly name: string;
      readonly rawArguments: string;
    }
  /** A call to a tool the request does not offer. */
  | {
      readonly type: 'unknown_tool';
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    };

export interface StepExpectation {
  /** The last message carries a result of this tool. */
  readonly lastMessageHasResultFor?: string;
  readonly toolsOffered?: readonly string[];
}

export interface ModelStep {
  readonly expect?: StepExpectation;
  readonly reply: ModelReply | ModelFault;
  /** Replaces the estimated token counts, for example to reach a budget. */
  readonly usage?: Partial<ModelUsage>;
  /**
   * Answers only a request whose latest tool result is an error, and is passed over otherwise: for
   * a model that asks again where a runtime may as well have asked again itself.
   */
  readonly onlyAfterError?: boolean;
  /** Answers this request and every further one: a model that fails however often it is asked. */
  readonly forever?: boolean;
}

/** The message of a planned tool fault: an adapter that rewrites a result still carries it. */
export const SCRIPTED_FAULT = 'scripted_fault';

/** Each request of a run takes the next step, a retried one as well. */
export type ModelScript = readonly ModelStep[];

export interface ModelRequest {
  readonly model: string;
  readonly system: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools: readonly (Readonly<Record<string, unknown>> & { readonly name: string })[];
  readonly stream: boolean;
}

/** `null` when the body is no Messages request. */
export function parseModelRequest(body: unknown): ModelRequest | null {
  if (!isObject(body)) return null;
  const { model, system, messages, tools = [], stream = false } = body;
  if (typeof model !== 'string' || typeof stream !== 'boolean') return null;
  if (!Array.isArray(messages) || messages.length === 0 || !Array.isArray(tools)) return null;
  const message = (m: unknown) =>
    isObject(m) &&
    (m['role'] === 'user' || m['role'] === 'assistant' || m['role'] === 'system') &&
    (typeof m['content'] === 'string' || Array.isArray(m['content']));
  if (!messages.every(message)) return null;
  if (!tools.every((t) => isObject(t) && typeof t['name'] === 'string')) return null;
  return {
    model,
    system,
    messages: messages as ModelRequest['messages'],
    tools: tools as ModelRequest['tools'],
    stream,
  };
}

const blocksOf = (content: unknown): Record<string, unknown>[] =>
  Array.isArray(content) ? content.filter(isObject) : [];

export const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : blocksOf(content)
        .map((block) => (typeof block['text'] === 'string' ? block['text'] : ''))
        .join('');

/** The tool results in `messages`, in order, each with the name of the call it answers. */
function toolResults(messages: ModelRequest['messages']) {
  const names = new Map<unknown, unknown>();
  const results: { name: unknown; block: Record<string, unknown>; message: number }[] = [];
  messages.forEach((message, index) => {
    for (const block of blocksOf(message.content)) {
      if (block['type'] === 'tool_use') names.set(block['id'], block['name']);
      if (block['type'] === 'tool_result') {
        results.push({ name: names.get(block['tool_use_id']), block, message: index });
      }
    }
  });
  return results;
}

/** Why the request does not meet the expectation, or `null`. Never quotes the conversation. */
export function unmetExpectation(expect: StepExpectation, request: ModelRequest): string | null {
  const offered = new Set(request.tools.map((tool) => tool.name));
  const missing = (expect.toolsOffered ?? []).filter((name) => !offered.has(name));
  if (missing.length > 0) return `tool not offered: ${missing.join(', ')}`;
  const wanted = expect.lastMessageHasResultFor;
  if (wanted === undefined) return null;
  const last = request.messages.length - 1;
  return toolResults(request.messages).some((r) => r.message === last && r.name === wanted)
    ? null
    : `the last message has no result for tool ${wanted}`;
}

/** Whether the latest tool result of the last message says that the call failed. */
export function lastResultIsError({ messages }: ModelRequest): boolean {
  const latest = toolResults(messages)
    .filter((r) => r.message === messages.length - 1)
    .at(-1);
  if (latest === undefined) return false;
  if (latest.block['is_error'] === true) return true;
  const text = textOf(latest.block['content']);
  return (
    text.includes(SCRIPTED_FAULT) ||
    outcomesIn(text).some(({ value }) => value['status'] === 'error')
  );
}

export class UnresolvedReference extends Error {
  override readonly name = 'UnresolvedReference';
}

function lookUp(reference: string, messages: ModelRequest['messages']): unknown {
  // A tool name may hold a dot itself: the longest name with a result that the reference begins
  // with is the tool, and the rest is the path.
  const results = toolResults(messages);
  const tool = results
    .flatMap(({ name }) =>
      typeof name === 'string' && (reference === name || reference.startsWith(`${name}.`))
        ? [name]
        : [],
    )
    .sort((a, b) => b.length - a.length)[0];
  const found = results.filter((r) => r.name === tool).at(-1);
  const fail = (why: string) => new UnresolvedReference(`${reference}: ${why}`);
  if (tool === undefined || found === undefined) throw fail('no result of this tool');
  const rest = reference.slice(tool.length + 1);
  const path = rest === '' ? [] : rest.split('.');
  if (found.block['is_error'] === true) throw fail('the latest result is an error');
  const text = textOf(found.block['content']);
  // The outcome of a tool, inside whatever wraps it; a result that states none is taken as it is.
  let value: unknown = outcomesIn(text).find(
    ({ value: one }) => 'data' in one && outcomesIn(one['data']).length === 0,
  )?.value;
  if (value === undefined) {
    try {
      value = JSON.parse(text);
    } catch {
      if (path.length === 0) return text;
      throw fail('the result is not JSON');
    }
  }
  for (const segment of path) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, segment)) {
      throw fail('no such path');
    }
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

export function resolveArguments(value: unknown, messages: ModelRequest['messages']): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveArguments(item, messages));
  if (!isObject(value)) return value;
  const reference = value['$result'];
  if (typeof reference === 'string' && Object.keys(value).length === 1) {
    return lookUp(reference, messages);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolveArguments(item, messages)]),
  );
}
