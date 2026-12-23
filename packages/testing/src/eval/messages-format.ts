// The response side of the Anthropic Messages format: one message, or the same as server-sent
// events.
import type { ModelUsage } from './model-script.js';

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool_use';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
      /** The argument text of a stream, when it is not the JSON of `input`. */
      readonly raw?: string;
    };

export interface FakeMessage {
  readonly id: string;
  readonly model: string;
  readonly content: readonly ContentBlock[];
  readonly usage: ModelUsage;
}

const stopReason = (content: readonly ContentBlock[]) =>
  content.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn';

const usageOf = ({ inputTokens, outputTokens, cachedInputTokens }: ModelUsage) => ({
  input_tokens: inputTokens,
  output_tokens: outputTokens,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: cachedInputTokens,
});

export function messageBody(message: FakeMessage): string {
  return JSON.stringify({
    id: message.id,
    type: 'message',
    role: 'assistant',
    model: message.model,
    content: message.content.map((block) =>
      block.type === 'text'
        ? block
        : { type: block.type, id: block.id, name: block.name, input: block.input },
    ),
    stop_reason: stopReason(message.content),
    stop_sequence: null,
    usage: usageOf(message.usage),
  });
}

const event = (type: string, data: object): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** In two pieces, so that a client has to put them together. */
const halves = (text: string): string[] => {
  const middle = Math.ceil(text.length / 2);
  return [text.slice(0, middle), text.slice(middle)].filter((piece) => piece !== '');
};

export function messageEvents(message: FakeMessage): string[] {
  const start = event('message_start', {
    message: {
      id: message.id,
      type: 'message',
      role: 'assistant',
      model: message.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { ...usageOf(message.usage), output_tokens: 1 },
    },
  });
  const blocks = message.content.flatMap((block, index) => {
    const open =
      block.type === 'text'
        ? { type: 'text', text: '' }
        : { type: 'tool_use', id: block.id, name: block.name, input: {} };
    const deltas =
      block.type === 'text'
        ? halves(block.text).map((text) => ({ type: 'text_delta', text }))
        : halves(block.raw ?? JSON.stringify(block.input)).map((partial_json) => ({
            type: 'input_json_delta',
            partial_json,
          }));
    return [
      event('content_block_start', { index, content_block: open }),
      ...deltas.map((delta) => event('content_block_delta', { index, delta })),
      event('content_block_stop', { index }),
    ];
  });
  return [
    start,
    ...blocks,
    event('message_delta', {
      delta: { stop_reason: stopReason(message.content), stop_sequence: null },
      usage: { output_tokens: message.usage.outputTokens },
    }),
    event('message_stop', {}),
  ];
}

export const errorBody = (type: string, message: string): string =>
  JSON.stringify({ type: 'error', error: { type, message } });
