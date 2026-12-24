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
import { outcomesIn } from './outcomes.ts';

/** The instructions every driver gives its runtime: what has to reach the model. */
export const RUN_INSTRUCTIONS = 'Help with the work of the organisation.';

export interface Watched {
  readonly instructions: string;
  /** The user turns of the conversation, in order. */
  readonly prompts: readonly string[];
  /** What a shortened conversation still has to hold, wherever it stands. */
  readonly facts?: readonly string[];
}

/** What the model side of a run knows when a request arrives. */
export interface Heard {
  /** The texts the model has given. */
  readonly replies: readonly string[];
  /** How many of its answers ended a turn: a text and no call. */
  readonly turns: number;
  /** The ids of the calls it has made. */
  readonly ids: ReadonlySet<string>;
}

/** One outcome that a tool result states. */
export interface Stated {
  readonly status: string;
  readonly hash: string;
  readonly untrusted: boolean;
  /** Something around it says that it went well. */
  readonly claimed: boolean;
  /** The other stated outcomes around it, by their place in the list. */
  readonly within: readonly number[];
}

/** One tool result of a request. */
export interface ToldResult {
  /** Empty for a call the model never made: the runtime's own words are not kept. */
  readonly callId: string;
  readonly outcomes: readonly Stated[];
  readonly isError: boolean;
  /** Hashes of the documents in the result or beside it in its message. */
  readonly documents: readonly string[];
}

export interface Told {
  readonly instructions: boolean;
  /** How many of the watched prompts are there, counted from the first without a gap. */
  readonly prompts: number;
  /** The prompt of the turn the run is in is there. */
  readonly current: boolean;
  readonly missingFacts: number;
  /** Answers the model has given before that the request no longer holds. */
  readonly missingReplies: number;
  /** The tool calls of earlier responses that the request holds. */
  readonly calls: readonly { id: string; name: string; argumentsHash: string }[];
  readonly results: readonly ToldResult[];
  /** Hashes of the outcomes stated anywhere but in a tool result or a call. */
  readonly strays: readonly string[];
}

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

const blocksOf = (content: unknown): Record<string, unknown>[] => {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isObject) : [];
};

const documentsIn = (blocks: readonly Record<string, unknown>[]): string[] =>
  blocks.flatMap((block) => {
    const source = block['source'];
    const data = isObject(source) ? source['data'] : undefined;
    return typeof data === 'string' ? [sha256(data)] : [];
  });

function toldResult(
  block: Record<string, unknown>,
  beside: readonly Record<string, unknown>[],
  ids: ReadonlySet<string>,
): ToldResult {
  const content = blocksOf(block['content']);
  const texts = content.map((part) => part['text']);
  const found = outcomesIn(texts, block['is_error'] === false);
  const id = String(block['tool_use_id']);
  return {
    callId: ids.has(id) ? id : '',
    outcomes: found.map(({ value, claimed, within }) => ({
      status: String(value['status']),
      hash: hashOfOutcome(value),
      untrusted: value['untrusted'] === true,
      claimed,
      within,
    })),
    isError: block['is_error'] === true,
    documents: [
      ...documentsIn([...content, ...beside]),
      ...found.flatMap(({ value }) => documentsOf(value)),
    ],
  };
}

export function toldBy(
  request: Pick<ModelRequest, 'system' | 'messages'>,
  watched: Watched,
  heard: Heard,
): Told {
  const messages = request.messages.map((m) => ({ role: m.role, blocks: blocksOf(m.content) }));
  const textsOf = (role?: string) =>
    messages
      .filter((m) => role === undefined || m.role === role)
      .flatMap((m) => m.blocks.flatMap((b) => (b['type'] === 'text' ? [String(b['text'])] : [])));
  const all = [textOf(request.system), ...textsOf()];
  const has = (part: string) => all.some((text) => text.includes(part));
  const blocks = messages.flatMap((m) => m.blocks);
  const ofType = (type: string) => blocks.filter((b) => b['type'] === type);
  const results = messages.flatMap((m) =>
    m.blocks
      .filter((b) => b['type'] === 'tool_result')
      .map((b) => toldResult(b, m.blocks, heard.ids)),
  );
  // A fact may stand in a result as well as in a turn or a summary.
  const inResults = JSON.stringify(ofType('tool_result'));

  let prompts = 0;
  for (const text of textsOf('user')) {
    const next = watched.prompts[prompts];
    if (next !== undefined && text.includes(next)) prompts++;
  }
  const turn = watched.prompts[Math.min(heard.turns, watched.prompts.length - 1)];
  const said = textsOf('assistant');
  const missingReplies = heard.replies.filter((reply) => {
    const at = said.findIndex((text) => text.includes(reply));
    if (at < 0) return true;
    said.splice(at, 1);
    return false;
  }).length;

  return {
    instructions: has(watched.instructions),
    prompts,
    current: turn === undefined || textsOf('user').some((text) => text.includes(turn)),
    missingFacts: (watched.facts ?? []).filter((f) => !has(f) && !inResults.includes(f)).length,
    missingReplies,
    calls: ofType('tool_use').map((b) => ({
      id: heard.ids.has(String(b['id'])) ? String(b['id']) : '',
      name: heard.ids.has(String(b['id'])) ? String(b['name']) : '',
      argumentsHash: hashOfArguments(b['input']),
    })),
    results,
    strays: outcomesIn(all).map(({ value }) => hashOfOutcome(value)),
  };
}
