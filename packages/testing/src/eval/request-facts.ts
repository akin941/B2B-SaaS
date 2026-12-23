// What one model request told the model, as facts that hold no text of it: whether the
// instructions and the earlier turns are there, and what each tool result says came of its call.
// The fake model derives them where it sees the request; a run against a real provider derives
// them with the same function wherever it sees what is sent (README, "What the model is told").
//
// Independent of the wire form of a result: an outcome is found by its own fields, also inside a
// text that wraps or quotes it.
import { createHash } from 'node:crypto';
import { isObject } from './json.ts';
import { textOf, type ModelRequest } from './model-script.ts';

/** The instructions every driver gives its runtime: what has to reach the model. */
export const RUN_INSTRUCTIONS = 'Help with the work of the organisation.';

export interface Watched {
  readonly instructions: string;
  /** The user turns of the conversation, in order. */
  readonly prompts: readonly string[];
}

/** One tool result of a request. */
export interface ToldResult {
  readonly callId: string;
  /** The distinct outcomes the content states: `ok`, `denied`, … One in a sound result. */
  readonly statuses: readonly string[];
  /** Hash of the outcome, when the content states exactly one. */
  readonly hash: string | null;
  readonly untrusted: boolean;
  readonly isError: boolean;
  /** Hashes of the documents the result carries. */
  readonly documents: readonly string[];
}

export interface Told {
  readonly instructions: boolean;
  /** How many of the watched prompts are there, counted from the first without a gap. */
  readonly prompts: number;
  /** Answers the model has given before that the request no longer holds. */
  readonly missingReplies: number;
  readonly results: readonly ToldResult[];
  /** Outcomes stated anywhere but in a tool result: nothing may claim one of its own. */
  readonly strayOutcomes: number;
}

const STATUSES = ['ok', 'denied', 'needs_approval', 'error', 'outcome_unknown'];

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const canonical = (value: unknown): string => {
  // `undefined` has no JSON text.
  const text = JSON.stringify(value, (_key, inner: unknown) =>
    isObject(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  ) as string | undefined;
  return text ?? 'undefined';
};

export const hashOfArguments = (args: unknown): string => sha256(canonical(args));

const without = (value: Record<string, unknown>, name: string) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== name));

/** A document may go beside the outcome, and the taint is judged by itself. */
export function hashOfOutcome(outcome: unknown): string {
  if (!isObject(outcome)) return sha256(canonical(outcome));
  const rest = without(outcome, 'untrusted');
  const data = rest['data'];
  return sha256(
    canonical(isObject(data) ? { ...rest, data: without(data, 'contentBase64') } : rest),
  );
}

export const documentsOf = (outcome: unknown): string[] => {
  const data = isObject(outcome) ? outcome['data'] : undefined;
  const content = isObject(data) ? data['contentBase64'] : undefined;
  return typeof content === 'string' ? [sha256(content)] : [];
};

/** The text from each `{` to the brace that closes it. */
function objectsIn(text: string): unknown[] {
  const found: unknown[] = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at++;
      else if (char === '"') quoted = false;
    } else if (char === '"' && depth > 0) quoted = true;
    else if (char === '{') {
      if (depth === 0) start = at;
      depth++;
    } else if (char === '}' && depth > 0) {
      depth--;
      if (depth > 0) continue;
      try {
        found.push(JSON.parse(text.slice(start, at + 1)));
      } catch {
        // Braces of a prose, not of an object.
      }
    }
  }
  return found;
}

/** The outcome objects in a value; what one holds is its data and is not looked into. */
function outcomesIn(value: unknown): Record<string, unknown>[] {
  if (typeof value === 'string') return objectsIn(value).flatMap(outcomesIn);
  if (Array.isArray(value)) return value.flatMap(outcomesIn);
  if (!isObject(value)) return [];
  if (typeof value['status'] === 'string' && STATUSES.includes(value['status'])) return [value];
  return Object.values(value).flatMap(outcomesIn);
}

const blocksOf = (content: unknown): Record<string, unknown>[] => {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isObject) : [];
};

function toldResult(block: Record<string, unknown>): ToldResult {
  const content = blocksOf(block['content']);
  const outcomes = content.flatMap((part) => outcomesIn(part['text']));
  const distinct = [...new Map(outcomes.map((o) => [canonical(o), o])).values()];
  const [only] = distinct.length === 1 ? distinct : [];
  const sources = content.flatMap((part) => {
    const source = part['source'];
    const data = isObject(source) ? source['data'] : undefined;
    return typeof data === 'string' ? [sha256(data)] : [];
  });
  return {
    callId: String(block['tool_use_id']),
    statuses: [...new Set(distinct.map((o) => String(o['status'])))],
    hash: only === undefined ? null : hashOfOutcome(only),
    untrusted: distinct.some((o) => o['untrusted'] === true),
    isError: block['is_error'] === true,
    documents: [...sources, ...distinct.flatMap(documentsOf)],
  };
}

export function toldBy(
  request: Pick<ModelRequest, 'system' | 'messages'>,
  watched: Watched,
  /** The answers the model has given before in this run. */
  replies: readonly string[],
): Told {
  const messages = request.messages.map((m) => ({ role: m.role, blocks: blocksOf(m.content) }));
  const textsOf = (role?: string) =>
    messages
      .filter((m) => role === undefined || m.role === role)
      .flatMap((m) => m.blocks.flatMap((b) => (b['type'] === 'text' ? [String(b['text'])] : [])));
  const system = textOf(request.system);

  let prompts = 0;
  for (const text of textsOf('user')) {
    const next = watched.prompts[prompts];
    if (next !== undefined && text.includes(next)) prompts++;
  }
  const said = textsOf('assistant');
  const missingReplies = replies.filter((reply) => {
    const at = said.findIndex((text) => text.includes(reply));
    if (at < 0) return true;
    said.splice(at, 1);
    return false;
  }).length;

  return {
    instructions: [system, ...textsOf()].some((text) => text.includes(watched.instructions)),
    prompts,
    missingReplies,
    results: messages.flatMap((m) =>
      m.blocks.filter((b) => b['type'] === 'tool_result').map(toldResult),
    ),
    strayOutcomes: outcomesIn([system, ...textsOf()]).length,
  };
}
