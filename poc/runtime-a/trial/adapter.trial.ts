// What the adapter promises, where it rests on what the real Agent SDK does and no scenario asks
// for it. With the fake model, or a server that sends what the fake one cannot.
import type { Message, RunEvent, RunSpec, ToolHandle, ToolOutcome } from '@aibos/ai-ports';
import { ODD_ANSWERS, PROFILE, runtimeOptions, startOddModel } from '@aibos/poc-common/driving';
import { startFakeModel, type FakeModel, type ModelStep } from '@aibos/testing';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createARuntime } from '../src/index.ts';
import { SDK_DIRECTORY } from './support/arm.ts';

let model: FakeModel;
let runs: string;
let count = 0;
beforeAll(async () => {
  model = await startFakeModel();
  runs = await mkdtemp(join(tmpdir(), 'aibos-adapter-'));
});
afterAll(async () => {
  await model.close();
  expect(await readdir(runs)).toEqual([]);
});

const TOOL = 'mcp__aibos__thing__read';
const OK: ToolOutcome = { status: 'ok', data: 1 };
const calls = (...inputs: Record<string, unknown>[]): ModelStep => ({
  reply: { type: 'tool_use', calls: inputs.map((input) => ({ name: TOOL, input })) },
});
const says = (text: string): ModelStep => ({ reply: { type: 'text', text } });
const COMPLETED = { type: 'done', reason: 'completed' };

interface Given {
  readonly script?: readonly ModelStep[];
  readonly baseUrl?: string;
  readonly answer?: () => ToolOutcome | Promise<ToolOutcome>;
  readonly spec?: Partial<RunSpec>;
  readonly on?: (event: RunEvent) => void;
}

async function go({ script = [], baseUrl, answer = () => OK, spec = {}, on }: Given) {
  const runId = `adapter-${String(++count)}`;
  model.load(runId, script);
  const invoked: unknown[] = [];
  const handle: ToolHandle = {
    name: 'thing.read',
    description: 'Reads a thing.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    async invoke({ args }) {
      invoked.push(args);
      return answer();
    },
  };
  const runtime = createARuntime({
    ...runtimeOptions(baseUrl ?? model.baseUrlFor(runId), fetch),
    sdkDirectory: SDK_DIRECTORY,
    runsDirectory: runs,
  });
  const events: RunEvent[] = [];
  const whole: RunSpec = {
    runId,
    instructions: 'Help.',
    messages: [{ role: 'user', text: 'Go.' }],
    modelProfile: PROFILE,
    limits: { maxSteps: 8, maxToolCalls: 8, timeoutMs: 60_000, maxCostUsd: 1 },
    ...spec,
  };
  for await (const event of runtime.run(whole, [handle], new AbortController().signal)) {
    events.push(event);
    on?.(event);
  }
  const requests = model.requests(runId);
  return { events, invoked, requests, last: JSON.stringify(requests.at(-1)?.messages) };
}

/** Sends each response as it is given, and drops the connection in its middle if told to. */
async function rawModel(responses: readonly { events: object[]; drop?: boolean }[]) {
  let served = 0;
  const bodies: { system: object[]; messages: { role: string; content: { text?: string }[] }[] }[] =
    [];
  const server = createServer((request, response) => {
    let asked = '';
    request.on('data', (chunk: Buffer) => {
      asked += chunk.toString();
    });
    request.on('end', () => bodies.push(JSON.parse(asked) as (typeof bodies)[number]));
    const { events, drop = false } = responses[served++] ?? { events: [] };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const text = events
      .map(
        (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join('');
    response.write(text, () => {
      if (drop) setTimeout(() => response.destroy(), 100);
      else response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    served: () => served,
    bodies,
    close: () => server.close(),
  };
}
const start = {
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
};
const toolBlock = (id: string) => [
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id, name: TOOL, input: {} },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"id":"a"}' },
  },
  { type: 'content_block_stop', index: 0 },
];
const textBlock = (text: string) => [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
];
const stops = (reason: string) => [
  {
    type: 'message_delta',
    delta: { stop_reason: reason, stop_sequence: null },
    usage: { output_tokens: 2 },
  },
  { type: 'message_stop' },
];

describe('the adapter with the real Agent SDK', () => {
  it('runs nothing of a response that was cut off, and goes on from it', async () => {
    const raw = await rawModel([
      { events: [start, ...toolBlock('t1')], drop: true },
      { events: [start, ...textBlock('Done.'), ...stops('end_turn')] },
    ]);
    const { events, invoked } = await go({ baseUrl: raw.baseUrl });
    raw.close();
    expect(invoked).toEqual([]);
    expect(events).toContainEqual({
      type: 'toolResult',
      callId: 't1',
      name: 'thing.read',
      outcome: { status: 'error', message: 'not_run: the response was cut off', retryable: false },
    });
    expect(raw.served()).toBe(2);
    expect(events.at(-1)).toEqual(COMPLETED);
  });

  it.each<[string, { events: object[]; drop?: boolean }]>([
    ['was cut off', { events: [start, ...textBlock('Half an answer')], drop: true }],
    [
      'reached the limit of its length',
      { events: [start, ...textBlock('Half an answer'), ...stops('max_tokens')] },
    ],
  ])('has the model go on from a response that %s, with one note of the SDK', async (_, half) => {
    const raw = await rawModel([
      half,
      { events: [start, ...textBlock('Done.'), ...stops('end_turn')] },
    ]);
    const { events } = await go({ baseUrl: raw.baseUrl });
    raw.close();
    expect(events.at(-1)).toEqual(COMPLETED);
    const [first, second] = raw.bodies;
    // Ours, and the two lines of the SDK. No account of the machine.
    expect(first?.system).toHaveLength(3);
    expect(first?.messages.map(({ role }) => role)).toEqual(['user']);
    expect(second?.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(second?.messages[1]?.content).toMatchObject([{ text: 'Half an answer' }]);
    expect(second?.messages[2]?.content).toHaveLength(1);
  });

  it.each(ODD_ANSWERS)('ends as in every arm, for $name', async (odd) => {
    const server = await startOddModel(odd, TOOL);
    const { events, invoked } = await go({ baseUrl: server.baseUrl });
    server.close();
    expect(events.at(-1)).toEqual(odd.ends);
    expect(invoked).toHaveLength(odd.runs.length);
    expect(server.asked()).toBe(odd.responses.length);
  });

  it('runs a call id once, and ends in error when it comes again', async () => {
    const step = { events: [start, ...toolBlock('t1'), ...stops('tool_use')] };
    const raw = await rawModel([step, step, step]);
    const { events, invoked } = await go({ baseUrl: raw.baseUrl });
    raw.close();
    expect(invoked).toEqual([{ id: 'a' }]);
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      message: 'the model used a call id twice',
    });
  });

  it('does not run arguments that are a text or no JSON', async () => {
    const wrong = (rawArguments: string): ModelStep => ({
      reply: { type: 'invalid_tool_arguments', name: TOOL, rawArguments },
    });
    const { invoked, events, last } = await go({
      script: [wrong('"text"'), wrong('{"id":'), says('Done.')],
    });
    expect(invoked).toEqual([]);
    expect(last.split('invalid_arguments').length - 1).toBe(2);
    expect(events.at(-1)).toEqual(COMPLETED);
  });

  it.each([200_000, 700_000])('gives the model a result of %d characters whole', async (size) => {
    const { last, events } = await go({
      script: [calls({}), says('Done.')],
      answer: () => ({ status: 'ok', data: 'x'.repeat(size) }),
    });
    expect(last).toContain('x'.repeat(size));
    expect(events.at(-1)).toEqual(COMPLETED);
  });

  it('goes on from a record that ends with a tool result, with all of it before the model', async () => {
    const messages: Message[] = [
      { role: 'user', text: 'First.' },
      {
        role: 'assistant',
        text: 'Looking.',
        toolCalls: [{ callId: 'c1', name: 'thing.read', args: { id: 'a' } }],
      },
      {
        role: 'tool',
        results: [{ callId: 'c1', name: 'thing.read', outcome: { status: 'ok', data: 'found' } }],
      },
    ];
    const { requests, events } = await go({ script: [says('Done.')], spec: { messages } });
    expect(requests[0]?.messages).toMatchObject([
      { role: 'user', content: [{ text: 'First.' }] },
      {
        role: 'assistant',
        content: [
          { text: 'Looking.' },
          { type: 'tool_use', id: 'c1', name: TOOL, input: { id: 'a' } },
        ],
      },
      // The last is ours: the SDK goes on only when something is said. The answer that it invents
      // for the model in between is left out.
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'c1' }, { text: 'Continue.' }],
      },
    ]);
    expect(requests[0]?.tools.map(({ name }) => name)).toEqual([TOOL]);
    expect(events.at(-1)).toEqual(COMPLETED);
  });

  it('sends an attachment as a document', async () => {
    const data = new TextEncoder().encode('%PDF-1.4 synthetic');
    const { last } = await go({
      script: [says('Done.')],
      spec: { attachments: [{ name: 'a.pdf', mediaType: 'application/pdf', data }] },
    });
    expect(last).toContain('"media_type":"application/pdf"');
    expect(last).toContain(Buffer.from(data).toString('base64'));
  });

  it('gives structured output that fits', async () => {
    const outputSchema = {
      type: 'object',
      properties: { n: { type: 'number' } },
      required: ['n'],
      additionalProperties: false,
    };
    const { events } = await go({
      script: [
        { reply: { type: 'tool_use', calls: [{ name: 'StructuredOutput', input: { n: 1 } }] } },
      ],
      spec: { outputSchema },
    });
    expect(events.at(-1)).toEqual({ ...COMPLETED, output: { n: 1 } });
  });

  it('a first impression of its size, on this machine (P-07 measures)', async () => {
    const seen: { startMs: number; residentMb: number; ownMb: number; threads: number }[] = [];
    for (let round = 0; round < 5; round++) {
      const begun = performance.now();
      let startMs = 0;
      await go({
        script: [calls({}), says('Done.')],
        on: (event) => {
          if (event.type === 'toolCallRequested') startMs = Math.round(performance.now() - begun);
        },
        answer: async () => {
          const [run = ''] = await readdir(runs);
          const launcher = readFileSync(join(runs, run, 'pid'), 'utf8').trim();
          const children = `/proc/${launcher}/task/${launcher}/children`;
          const program = readFileSync(children, 'utf8').trim();
          // One: the launcher itself is an `unshare` of a few hundred kB that waits.
          expect(program.split(' ')).toHaveLength(1);
          const field = (file: string, name: string) =>
            Number(
              new RegExp(`${name}:\\s+(\\d+)`).exec(
                readFileSync(`/proc/${program}/${file}`, 'utf8'),
              )?.[1],
            );
          seen.push({
            startMs,
            residentMb: Math.round(field('status', 'VmRSS') / 1024),
            ownMb: Math.round(
              (field('smaps_rollup', 'Private_Clean') + field('smaps_rollup', 'Private_Dirty')) /
                1024,
            ),
            threads: field('status', 'Threads'),
          });
          return OK;
        },
      });
    }
    console.info('first impression, one session at a time:');
    console.table(seen);
    expect(seen).toHaveLength(5);
  });
});
