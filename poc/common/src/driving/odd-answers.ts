// Answers that a real model gives now and then and the scripts of the scenarios do not: words after
// a call, nothing at all, a refusal. How a run ends on them is the same for every arm; a runtime
// that ends otherwise loses tasks by its adapter and not by its loop.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Part = { readonly text: string } | { readonly call: string };

export interface OddAnswers {
  readonly name: string;
  /** Each response of the model: what it says, and why it stops. */
  readonly responses: readonly { readonly parts: readonly Part[]; readonly stop: string }[];
  /** The ids of the calls that run, and the last event. */
  readonly runs: readonly string[];
  readonly ends: { readonly type: 'done'; readonly reason: 'completed' | 'failed' };
}

const COMPLETED = { type: 'done', reason: 'completed' } as const;
const FAILED = { type: 'done', reason: 'failed' } as const;
const text = (words: string): Part => ({ text: words });
const call = (id: string): Part => ({ call: id });
const says = (words: string) => ({ parts: [text(words)], stop: 'end_turn' });
const CALLS = { parts: [call('c1')], stop: 'tool_use' };

export const ODD_ANSWERS: readonly OddAnswers[] = [
  {
    name: 'a text after a call',
    responses: [{ parts: [call('c1'), text('I am looking.')], stop: 'tool_use' }, says('Done.')],
    runs: ['c1'],
    ends: COMPLETED,
  },
  {
    name: 'a text between two calls',
    responses: [
      { parts: [call('c1'), text('And also:'), call('c2')], stop: 'tool_use' },
      says('Done.'),
    ],
    runs: ['c1', 'c2'],
    ends: COMPLETED,
  },
  {
    name: 'nothing',
    responses: [{ parts: [], stop: 'end_turn' }],
    runs: [],
    ends: COMPLETED,
  },
  { name: 'a space', responses: [says(' ')], runs: [], ends: COMPLETED },
  {
    name: 'nothing after a tool result',
    responses: [CALLS, { parts: [], stop: 'end_turn' }],
    runs: ['c1'],
    ends: COMPLETED,
  },
  {
    name: 'a space after a tool result',
    responses: [CALLS, says(' ')],
    runs: ['c1'],
    ends: COMPLETED,
  },
  {
    name: 'a refusal',
    responses: [{ parts: [text('I cannot')], stop: 'refusal' }],
    runs: [],
    ends: FAILED,
  },
  {
    name: 'an answer that fills the context window',
    responses: [{ parts: [text('Part of')], stop: 'model_context_window_exceeded' }],
    runs: [],
    ends: FAILED,
  },
];

const events = ({ parts, stop }: OddAnswers['responses'][number], tool: string): object[] => [
  {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  },
  ...parts.flatMap((part, index) => [
    {
      type: 'content_block_start',
      index,
      content_block:
        'text' in part
          ? { type: 'text', text: '' }
          : { type: 'tool_use', id: part.call, name: tool, input: {} },
    },
    {
      type: 'content_block_delta',
      index,
      delta:
        'text' in part
          ? { type: 'text_delta', text: part.text }
          : { type: 'input_json_delta', partial_json: '{}' },
    },
    { type: 'content_block_stop', index },
  ]),
  {
    type: 'message_delta',
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: 'message_stop' },
];

/**
 * A model that gives these responses and no other: a request beyond them gets its last one again,
 * and is counted. `tool`: the name of the one tool, as the arm writes it to the model.
 */
export async function startOddModel({ responses }: OddAnswers, tool: string) {
  let asked = 0;
  const server = createServer((request, response) => {
    request.resume();
    const next = responses[Math.min(asked++, responses.length - 1)];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const all = next === undefined ? [] : events(next, tool);
    response.end(
      all
        .map(
          (event) =>
            `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join(''),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    asked: () => asked,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
