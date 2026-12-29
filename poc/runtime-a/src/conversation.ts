// What the model has been told in this run, in our own record. Every request of the runtime is read
// against it, and what goes to the provider is written from it: the runtime decides when the model
// is asked, not what it hears. It can leave out what the SDK does not keep of a response that was
// cut off, and it can add two notes of its own, known by their hash. Anything else that is missing,
// added or in another order is a contradiction, and ends the run.
import type { Message, ToolOutcome } from '@aibos/ai-ports';
import { createHash } from 'node:crypto';
import { apiMessage, isObject, resultContent, wireArguments } from './mapping.ts';

export type Role = 'user' | 'assistant';
export type Block = Readonly<Record<string, unknown>>;
export interface ApiMessage {
  readonly role: string;
  readonly content: unknown;
}

/** One thing that the model said, in the order it said it. */
export type Said =
  | { readonly text: string }
  | { readonly id: string; readonly name: string; readonly args: unknown };

export class Contradiction extends Error {}

/** Why an answer is not the end: what a note of the SDK may stand behind. */
type Unfinished = 'cut' | 'length';

interface Item {
  readonly role: Role;
  /** `undefined` for a result that is not there yet. */
  block: Block | undefined;
  /** What identifies it in the runtime's request. */
  readonly key: string;
  /** Of a call and of its result. */
  readonly callId?: string;
  /** Whether the last request of the runtime had it. */
  kept?: boolean;
  /** Of a response that was cut off, or a text of nothing but space: the SDK may not keep it. */
  readonly optional: boolean;
}

/**
 * The texts that the SDK puts among ours, by their SHA-256: none of them stands in the repository.
 * The two notes tell the model to go on, one after a response that was cut off, one after one that
 * reached the limit of its length. They are sent. The filler is an answer that no model gave: it is
 * left out, and so is every message of the role `system` (an account of the machine).
 */
const NOTES: Readonly<Record<Unfinished, string>> = {
  cut: '7c0af3208a725c37f21767ada138a69df9f0ace221cc114773bec26fb435ff6d',
  length: '087a6d9b53bb6db9e0dc2840044edb4a82960f52ab32f450797d7de7e6caa4a0',
};
const FILLER = '85caba2f4e18966971684fe6e699d5ae2415abee297b0901c721711030e77396';
/** How the SDK names itself to the model, and a line with its version for the provider. */
const OWN_NAME = '0d7062851dd7bd7e66d4be4f12ac4951e3d2f587ec408295333a49963bd3f6b7';
const OWN_VERSION = /^x-[a-z-]{1,40}: [a-z_]{1,20}=[\w.]{1,30}; [a-z_]{1,20}=[\w-]{1,20};$/;

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

const blocksOf = (content: unknown): Block[] =>
  typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : Array.isArray(content)
      ? content.filter(isObject)
      : [];

/** The mark of the SDK for what the provider should cache: the only thing it can say of a block. */
const marked = (block: Block): boolean => isObject(block['cache_control']);

const keyOf = (block: Block): string => {
  switch (block['type']) {
    case 'text':
      return `text ${String(block['text'])}`;
    case 'tool_use':
      return `call ${JSON.stringify([block['id'], block['name']])}`;
    case 'tool_result':
      return `result ${String(block['tool_use_id'])}`;
    default: {
      return `other ${JSON.stringify({ ...block, cache_control: undefined })}`;
    }
  }
};

/**
 * The parts of the system prompt that may go out, or `null` if this is no request of the run.
 * `unread`: only that is asked.
 */
export function systemOf(given: unknown, instructions: string, unread = false): Block[] | null {
  const blocks = blocksOf(given);
  if (!blocks.some((block) => block['text'] === instructions)) return null;
  if (unread) return [];
  const seen = new Set<string>();
  return blocks.map((block) => {
    const text = String(block['text']);
    const which = text === instructions ? 'ours' : hashOf(text) === OWN_NAME ? 'name' : 'version';
    const known = which !== 'version' || OWN_VERSION.test(text);
    // Each at most once: a line that is said a thousand times is paid for as often.
    if (block['type'] !== 'text' || !known || seen.has(which)) {
      throw new Contradiction('the runtime adds to the instructions');
    }
    seen.add(which);
    return {
      type: 'text',
      text,
      ...(marked(block) ? { cache_control: { type: 'ephemeral' } } : {}),
    };
  });
}

export function conversation(before: readonly Message[], prompt: readonly object[]) {
  const items: Item[] = [];
  /** Where the last answer begins and ends. */
  let last = { from: 0, to: 0 };
  /** Behind this many items stands an answer that the runtime may have the model go on from. */
  const unfinished = new Map<number, Unfinished>();
  const add = (role: Role, block: Block, optional = false) => {
    const callId = block['id'] ?? block['tool_use_id'];
    items.push({
      role,
      block,
      key: keyOf(block),
      ...(typeof callId === 'string' ? { callId } : {}),
      optional: optional || (block['type'] === 'text' && String(block['text']).trim() === ''),
    });
  };
  for (const message of before) {
    const said = apiMessage(message);
    for (const block of said?.content ?? []) add(said?.role ?? 'user', block as Block);
  }
  for (const block of prompt) add('user', block as Block);

  return {
    /** The model has answered: heard to the end for `reason`, or cut off (`undefined`). */
    answered(said: readonly Said[], reason: string | undefined): void {
      const cut = reason === undefined;
      const from = items.length;
      // The SDK moves the texts of an answer before its calls, wherever the model had them.
      const inOrder = [
        ...said.filter((one) => 'text' in one),
        ...said.filter((one) => !('text' in one)),
      ];
      for (const one of inOrder) {
        const block: Block =
          'text' in one
            ? { type: 'text', text: one.text }
            : { type: 'tool_use', id: one.id, name: one.name, input: wireArguments(one.args) };
        add('assistant', block, cut);
      }
      last = { from, to: items.length };
      if (cut) unfinished.set(items.length, 'cut');
      if (reason === 'max_tokens') unfinished.set(items.length, 'length');
      for (const one of said) {
        if ('text' in one) continue;
        const key = `result ${one.id}`;
        items.push({ role: 'user', block: undefined, key, callId: one.id, optional: cut });
      }
    },

    result(callId: string, outcome: ToolOutcome): void {
      const item = items.findLast(({ key }) => key === `result ${callId}`);
      if (item === undefined) return;
      item.block = { type: 'tool_result', tool_use_id: callId, ...resultContent(outcome) };
    },

    /** What to send for these messages of the runtime. */
    toSend(given: readonly ApiMessage[]): ApiMessage[] {
      const out: { role: Role; content: Block[] }[] = [];
      const send = (role: Role, block: Block, mark: boolean) => {
        const last = out.at(-1);
        const one = mark ? { ...block, cache_control: { type: 'ephemeral' } } : block;
        if (last?.role === role) last.content.push(one);
        else out.push({ role, content: [one] });
      };
      for (const item of items) item.kept = false;
      let at = 0;
      let noted = -1;
      /** Goes past what the runtime may have left out. */
      const passOptional = (until: (item: Item) => boolean) => {
        let next = at;
        for (let item = items[next]; item && !until(item) && item.optional; item = items[next]) {
          next += 1;
        }
        return next;
      };
      const seen = given.flatMap(({ role, content }) =>
        role === 'system' ? [] : blocksOf(content).map((block) => ({ role, block })),
      );
      for (let index = 0; index < seen.length; index++) {
        const { role, block } = seen[index] ?? { role: '', block: {} };
        const key = keyOf(block);
        if (block['type'] === 'tool_result') {
          // The results of one answer, which come in any order: ours are sent in the model's.
          const theirs = new Map<string, boolean>();
          for (; seen[index]?.block['type'] === 'tool_result'; index++) {
            const one = seen[index]?.block ?? {};
            if (theirs.has(keyOf(one))) throw new Contradiction('the runtime tells a result twice');
            theirs.set(keyOf(one), marked(one));
          }
          index -= 1;
          at = passOptional((item) => item.key.startsWith('result ') && theirs.has(item.key));
          for (let item = items[at]; item?.key.startsWith('result '); item = items[at]) {
            const mark = theirs.get(item.key);
            if (mark === undefined && !item.optional) {
              throw new Contradiction('the runtime leaves out a result');
            }
            if (mark !== undefined) {
              if (item.block === undefined)
                throw new Contradiction('the runtime has no result yet');
              theirs.delete(item.key);
              send('user', item.block, mark);
              item.kept = true;
            }
            at += 1;
          }
          if (theirs.size > 0) throw new Contradiction('the runtime tells a result of no call');
          continue;
        }
        const next = passOptional((item) => item.role === role && item.key === key);
        const item = items[next];
        if (item?.block !== undefined && item.role === role && item.key === key) {
          at = next + 1;
          send(item.role, item.block, marked(block));
          item.kept = true;
          continue;
        }
        const hash = block['type'] === 'text' ? hashOf(String(block['text'])) : '';
        if (role === 'assistant' && hash === FILLER) continue;
        const end = passOptional(() => false);
        const why = unfinished.get(at) ?? unfinished.get(end);
        if (role === 'user' && why !== undefined && hash === NOTES[why] && noted !== at) {
          noted = at;
          send('user', { type: 'text', text: String(block['text']) }, marked(block));
          continue;
        }
        throw new Contradiction('the runtime changes the conversation');
      }
      if (passOptional(() => false) < items.length) {
        throw new Contradiction('the runtime leaves out a part of the conversation');
      }
      // A call without its result, or the reverse, of a response that was cut off.
      for (const { callId, kept } of items) {
        if (callId !== undefined && items.some((i) => i.callId === callId && i.kept !== kept)) {
          throw new Contradiction('the runtime parts a call from its result');
        }
      }
      return out;
    },

    /** Of the text of the last answer, what the last request of the runtime still had. */
    keptText: (): string =>
      items
        .slice(last.from, last.to)
        .flatMap(({ kept, block }) =>
          kept === true && block?.['type'] === 'text' ? [String(block['text'])] : [],
        )
        .join(''),
  };
}
