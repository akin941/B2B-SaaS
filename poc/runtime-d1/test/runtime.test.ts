// The adapter against the fake model, with no database. The scripts here use the provider's names,
// so nothing stands between the adapter and the server.
import type {
  AgentRuntime,
  Message,
  RunEvent,
  RunSpec,
  ToolHandle,
  ToolOutcome,
} from '@aibos/ai-ports';
import { ODD_ANSWERS, startOddModel } from '@aibos/poc-common/driving';
import {
  assertNoProviderEgress,
  startFakeModel,
  type EgressGuard,
  type FakeModel,
  type ModelScript,
} from '@aibos/testing';
import { registerTelemetry } from 'ai';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createD1Runtime, MAX_RETRIES, type D1Options } from '../src/index.ts';

let model: FakeModel;
let egress: EgressGuard;
/** The SDK's own hosted service, which the guard does not know as a model provider. */
const GATEWAY_HOSTS = ['ai-gateway.vercel.sh', 'api.vercel.com', 'vercel.com'];
/** The fake model and the servers of these tests listen here, and nowhere else is contacted. */
const otherThanTheEndpoint = (hosts: readonly string[]) =>
  hosts.filter((host) => host !== '127.0.0.1');
beforeAll(() => {
  egress = assertNoProviderEgress({ extraHosts: GATEWAY_HOSTS });
});
afterAll(() => {
  const connections = egress.connections();
  egress.release();
  expect(connections.length).toBeGreaterThan(0);
  expect(otherThanTheEndpoint(connections)).toEqual([]);
});
beforeEach(async () => {
  model = await startFakeModel();
});
afterEach(async () => {
  await model.close();
});

const PRICE = { inputUsdPerMillion: 1, outputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.1 };

const options = (more: Partial<D1Options> = {}): D1Options => ({
  baseUrl: model.baseUrlFor('run'),
  apiKey: () => 'fake-key',
  models: { 'assistant-default': 'claude-haiku-5-5' },
  prices: { 'claude-haiku-5-5': PRICE },
  ...more,
});

const spec = (more: Partial<RunSpec> = {}, limits: Partial<RunSpec['limits']> = {}): RunSpec => ({
  runId: 'run',
  instructions: 'Help.',
  messages: [{ role: 'user', text: 'Go.' }],
  modelProfile: 'assistant-default',
  limits: { maxSteps: 8, maxToolCalls: 8, timeoutMs: 20_000, maxCostUsd: 1, ...limits },
  ...more,
});

const SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string' } },
  required: ['id'],
  additionalProperties: false,
};

function handle(
  answer: (args: unknown, signal: AbortSignal) => ToolOutcome | Promise<ToolOutcome> = () => ({
    status: 'ok',
    data: { done: true },
  }),
  name = 'thing.read',
) {
  const invoke = vi.fn<ToolHandle['invoke']>(async (call, signal) => answer(call.args, signal));
  return { name, description: 'Reads a thing.', inputSchema: SCHEMA, invoke };
}

const calls = (...ids: string[]): ModelScript[number] => ({
  reply: { type: 'tool_use', calls: ids.map((id) => ({ name: 'thing__read', input: { id } })) },
});
const says = (text: string): ModelScript[number] => ({ reply: { type: 'text', text } });

async function collect(events: AsyncIterable<RunEvent>, on?: (event: RunEvent) => void) {
  const all: RunEvent[] = [];
  for await (const event of events) {
    all.push(event);
    on?.(event);
  }
  return all;
}

const run = (
  runtime: AgentRuntime,
  tools: readonly ToolHandle[] = [],
  given = spec(),
  signal = new AbortController().signal,
  on?: (event: RunEvent) => void,
) => collect(runtime.run(given, tools, signal), on);

const ofType = <T extends RunEvent['type']>(events: readonly RunEvent[], type: T) =>
  events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

/** The content of the last message of the `n`th request. */
const lastContent = (n: number) =>
  model.requests('run')[n]?.messages.at(-1)?.content as Record<string, unknown>[];

describe('mapping', () => {
  it('gives the model names a provider takes, and reports ours', async () => {
    model.load('run', [calls('a'), says('Done.')]);
    const tool = handle();
    const events = await run(createD1Runtime(options()), [tool]);

    const [first] = model.requests('run');
    expect(first?.stream).toBe(true);
    expect(first?.model).toBe('claude-haiku-5-5');
    expect(first?.tools).toMatchObject([
      { name: 'thing__read', description: 'Reads a thing.', input_schema: SCHEMA },
    ]);
    expect(tool.invoke).toHaveBeenCalledWith(
      { callId: 'toolu_fake_1_1', args: { id: 'a' } },
      expect.any(AbortSignal),
    );
    expect(events.map((event) => event.type)).toEqual([
      'toolCallRequested',
      'toolResult',
      'usage',
      'checkpoint',
      'text',
      'text',
      'usage',
      'checkpoint',
      'done',
    ]);
    expect(ofType(events, 'toolResult')[0]?.name).toBe('thing.read');
    expect(ofType(events, 'checkpoint').at(-1)?.messages).toEqual([
      {
        role: 'assistant',
        text: '',
        toolCalls: [{ callId: 'toolu_fake_1_1', name: 'thing.read', args: { id: 'a' } }],
      },
      {
        role: 'tool',
        results: [
          {
            callId: 'toolu_fake_1_1',
            name: 'thing.read',
            outcome: { status: 'ok', data: { done: true } },
          },
        ],
      },
      { role: 'assistant', text: 'Done.' },
    ]);
    expect(ofType(events, 'done')).toEqual([{ type: 'done', reason: 'completed' }]);
    const [usage] = ofType(events, 'usage');
    expect(usage?.inputTokens).toBe(model.calls('run')[0]?.usage.inputTokens);
    expect(usage?.costUsd).toBeCloseTo(
      ((usage?.inputTokens ?? 0) * 1 + (usage?.outputTokens ?? 0) * 5) / 1_000_000,
      12,
    );
  });

  it('refuses two tools that would have one name', async () => {
    const events = await run(createD1Runtime(options()), [
      handle(undefined, 'a.b'),
      handle(undefined, 'a__b'),
    ]);
    expect(events).toEqual([
      { type: 'error', message: 'the run or the model stream failed', retryable: false },
    ]);
  });

  it.each<[ToolOutcome, boolean | undefined]>([
    [{ status: 'ok', data: 1 }, undefined],
    [{ status: 'denied', reason: 'forbidden' }, true],
    [{ status: 'needs_approval', proposalId: 'p-1' }, undefined],
    [{ status: 'error', message: 'no', retryable: false }, true],
    [{ status: 'outcome_unknown' }, undefined],
  ])('tells the model %o', async (outcome, isError) => {
    model.load('run', [calls('a'), says('Done.')]);
    const events = await run(createD1Runtime(options()), [handle(() => outcome)]);
    expect(lastContent(1)).toMatchObject([
      { type: 'tool_result', tool_use_id: 'toolu_fake_1_1', content: JSON.stringify(outcome) },
    ]);
    expect(lastContent(1)[0]?.['is_error']).toBe(isError);
    expect(ofType(events, 'toolResult')[0]?.outcome).toEqual(outcome);
    // After a proposal the loop goes on: the model says what waits (port question 4).
    expect(ofType(events, 'done')).toEqual([{ type: 'done', reason: 'completed' }]);
  });

  it('answers for a name that no handle has, and for arguments that are not JSON', async () => {
    model.load('run', [
      { reply: { type: 'unknown_tool', name: 'Read', input: { path: 'x' } } },
      {
        reply: { type: 'invalid_tool_arguments', name: 'thing__read', rawArguments: '{"id":' },
      },
      says('Done.'),
    ]);
    const tool = handle();
    const events = await run(createD1Runtime(options()), [tool]);
    expect(tool.invoke).not.toHaveBeenCalled();
    expect(ofType(events, 'toolCallRequested').map(({ name, args }) => [name, args])).toEqual([
      ['Read', { path: 'x' }],
      ['thing.read', '{"id":'],
    ]);
    expect(ofType(events, 'toolResult').map((e) => e.outcome)).toEqual([
      { status: 'error', message: 'unknown_tool', retryable: false },
      { status: 'error', message: 'invalid_arguments', retryable: false },
    ]);
    expect(ofType(events, 'done')).toEqual([{ type: 'done', reason: 'completed' }]);
  });

  it('gives an outcome, not an exception, for a handle that throws', async () => {
    model.load('run', [calls('a'), says('Done.')]);
    const tool = handle(() => {
      throw new Error('broken');
    });
    const events = await run(createD1Runtime(options()), [tool]);
    expect(ofType(events, 'toolResult')[0]?.outcome).toEqual({ status: 'outcome_unknown' });
    expect(ofType(events, 'done')).toEqual([{ type: 'done', reason: 'completed' }]);
  });

  it('sends an attachment as a document', async () => {
    model.load('run', [says('Done.')]);
    const data = new TextEncoder().encode('%PDF-1.4 synthetic');
    await run(
      createD1Runtime(options()),
      [],
      spec({ attachments: [{ name: 'a.pdf', mediaType: 'application/pdf', data }] }),
    );
    expect(lastContent(0)).toMatchObject([
      { type: 'text', text: 'Go.' },
      {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: Buffer.from(data).toString('base64'),
        },
      },
    ]);
  });

  it.each([
    ['{"n":1}', { type: 'done', reason: 'completed', output: { n: 1 } }],
    ['{"n":"one"}', { type: 'done', reason: 'failed' }],
    ['no JSON', { type: 'done', reason: 'failed' }],
  ])('judges the structured output %s', async (text, done) => {
    model.load('run', [says(text)]);
    const outputSchema = {
      type: 'object',
      properties: { n: { type: 'number' } },
      required: ['n'],
      additionalProperties: false,
    };
    const events = await run(createD1Runtime(options()), [], spec({ outputSchema }));
    expect(events.at(-1)).toEqual(done);
  });
});

/** A response the fake model cannot give: text that ends for `reason`. */
const endsWith = (reason: string): typeof fetch => {
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Part' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return () =>
    Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
};

describe('how a run ends', () => {
  it.each(ODD_ANSWERS)('as in every arm, for $name', async (odd) => {
    const server = await startOddModel(odd, 'thing__read');
    const tool = handle();
    const events = await run(createD1Runtime(options({ baseUrl: server.baseUrl })), [tool]);
    server.close();
    expect(events.at(-1)).toEqual(odd.ends);
    expect(tool.invoke.mock.calls.map(([call]) => call.callId)).toEqual(odd.runs);
    expect(server.asked()).toBe(odd.responses.length);
  });

  it.each(['max_tokens', 'refusal'])('failed for a response that ends by %s', async (reason) => {
    const events = await run(createD1Runtime(options({ fetch: endsWith(reason) })));
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'failed' });
  });

  it('error for a connection that drops in the middle', async () => {
    model.load('run', [{ reply: { type: 'broken_stream' } }]);
    const events = await run(createD1Runtime(options()));
    expect(events.filter((e) => e.type === 'done' || e.type === 'error')).toEqual([
      expect.objectContaining({ type: 'error' }),
    ]);
    expect(events.at(-1)?.type).toBe('error');
    expect(model.callCount('run')).toBe(1);
  });

  it('repeats a retryable provider error, and counts it', async () => {
    const limited = { reply: { type: 'rate_limit', retryAfterSeconds: 0 } } as const;
    model.load('run', [limited, limited, says('Done.')]);
    const events = await run(createD1Runtime(options()));
    expect(model.callCount('run')).toBe(1 + MAX_RETRIES);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
    // A repeated request is not a step: one response, one usage.
    expect(ofType(events, 'usage')).toHaveLength(1);
  });

  it('gives up after the last repetition, with an error that may be retried', async () => {
    const limited = { reply: { type: 'rate_limit', retryAfterSeconds: 0 } } as const;
    model.load('run', [limited, limited, limited, says('Never.')]);
    const events = await run(createD1Runtime(options()));
    expect(model.callCount('run')).toBe(1 + MAX_RETRIES);
    expect(events).toEqual([
      { type: 'error', message: 'model request failed (429)', retryable: true },
    ]);
  });

  it('does not repeat a request the provider refuses for good', async () => {
    model.load('run', []);
    const events = await run(createD1Runtime(options()));
    expect(model.callCount('run')).toBe(1);
    expect(events).toEqual([
      { type: 'error', message: 'model request failed (400)', retryable: false },
    ]);
  });

  it('cancelled between two steps: one request, and its usage alone', async () => {
    model.load('run', [calls('a'), says('Never.')]);
    const cancel = new AbortController();
    const events = await run(createD1Runtime(options()), [handle()], spec(), cancel.signal, (e) => {
      if (e.type === 'checkpoint') cancel.abort();
    });
    expect(model.callCount('run')).toBe(1);
    expect(ofType(events, 'usage')).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'cancelled' });
  });

  it('cancelled before the start: no request', async () => {
    model.load('run', [says('Never.')]);
    const events = await run(createD1Runtime(options()), [], spec(), AbortSignal.abort());
    expect(events).toEqual([{ type: 'done', reason: 'cancelled' }]);
    expect(model.callCount('run')).toBe(0);
  });

  it('cancelled in a response that never ends: the request is dropped', async () => {
    model.load('run', [{ reply: { type: 'no_end' } }]);
    const cancel = new AbortController();
    const events = await run(createD1Runtime(options()), [], spec(), cancel.signal, (event) => {
      if (event.type === 'text') cancel.abort();
    });
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'cancelled' });
    // Half an answer is not a message to continue from.
    expect(ofType(events, 'checkpoint')).toEqual([]);
    // The server saw the connection close: the request was still running.
    await vi.waitFor(() => {
      expect(model.calls('run')[0]?.durationMs).not.toBeNull();
    });
  });

  it('cancelled while a tool runs: the tool sees it, and is waited for', async () => {
    model.load('run', [calls('a', 'b'), says('Never.')]);
    const cancel = new AbortController();
    let settled = false;
    const tool = handle(async (_args, signal) => {
      cancel.abort();
      await new Promise((resolve) => setTimeout(resolve, 50));
      settled = signal.aborted;
      return { status: 'error', message: 'cancelled', retryable: false };
    });
    const events = await run(createD1Runtime(options()), [tool], spec(), cancel.signal);
    expect(settled).toBe(true);
    expect(tool.invoke).toHaveBeenCalledTimes(1);
    expect(model.callCount('run')).toBe(1);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'cancelled' });
    // Every call that was asked for has its result, so that the record can be continued.
    expect(ofType(events, 'toolResult')).toHaveLength(2);
    expect(ofType(events, 'checkpoint').at(-1)?.messages).toHaveLength(2);
  });

  it('a caller that stops listening stops the run', async () => {
    model.load('run', [calls('a'), calls('b'), says('Never.')]);
    const tool = handle(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { status: 'ok', data: 1 };
    });
    const events = createD1Runtime(options()).run(spec(), [tool], new AbortController().signal);
    for await (const event of events) {
      if (event.type === 'checkpoint') break;
    }
    const made = () => [model.callCount('run'), tool.invoke.mock.calls.length];
    const atTheBreak = made();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(made()).toEqual(atTheBreak);
  });

  it.each(['toolCallRequested', 'toolResult', 'usage', 'checkpoint'])(
    'asks nothing further while the caller has not taken the step: at %s',
    async (at) => {
      model.load('run', [calls('a'), calls('b'), says('Done.')]);
      let madeByThen = 0;
      const events = createD1Runtime(options()).run(
        spec(),
        [handle()],
        new AbortController().signal,
      );
      for await (const event of events) {
        if (event.type === at && madeByThen === 0) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          madeByThen = model.callCount('run');
        }
      }
      expect(madeByThen).toBe(1);
      expect(model.callCount('run')).toBe(3);
    },
  );

  it('cancelled while it waits to repeat a request', async () => {
    model.load('run', [{ reply: { type: 'rate_limit', retryAfterSeconds: 30 } }, says('Never.')]);
    const cancel = new AbortController();
    setTimeout(() => {
      cancel.abort();
    }, 200);
    const events = await run(createD1Runtime(options()), [], spec(), cancel.signal);
    expect(events).toEqual([{ type: 'done', reason: 'cancelled' }]);
    expect(model.callCount('run')).toBe(1);
  });

  it('limit at the time limit', async () => {
    model.load('run', [{ reply: { type: 'no_end' } }]);
    const events = await run(createD1Runtime(options()), [], spec({}, { timeoutMs: 200 }));
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it('limit at the step limit, after the tools of that step', async () => {
    model.load('run', [calls('a'), calls('b'), says('Never.')]);
    const tool = handle();
    const events = await run(createD1Runtime(options()), [tool], spec({}, { maxSteps: 2 }));
    expect(model.callCount('run')).toBe(2);
    expect(tool.invoke).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it('limit at the tool call limit: the call over it is not run', async () => {
    model.load('run', [calls('a', 'b', 'c'), says('Never.')]);
    const tool = handle();
    const events = await run(createD1Runtime(options()), [tool], spec({}, { maxToolCalls: 2 }));
    expect(tool.invoke).toHaveBeenCalledTimes(2);
    expect(ofType(events, 'toolResult').at(-1)?.outcome).toEqual({
      status: 'denied',
      reason: 'limit',
    });
    expect(model.callCount('run')).toBe(1);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it('limit at the cost limit, after the response that crosses it', async () => {
    const usage = { inputTokens: 100_000, outputTokens: 0, cachedInputTokens: 0 };
    model.load('run', [
      { ...calls('a'), usage },
      { ...calls('b'), usage },
      { ...calls('c'), usage },
    ]);
    // 0.1 USD a response: the second one crosses 0.15.
    const events = await run(
      createD1Runtime(options()),
      [handle()],
      spec({}, { maxCostUsd: 0.15 }),
    );
    expect(model.callCount('run')).toBe(2);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it.each([Number.NaN, -1, Infinity])('error, and no request, for a price of %d', async (usd) => {
    model.load('run', [says('Never.')]);
    const prices = { 'claude-haiku-5-5': { ...PRICE, outputUsdPerMillion: usd } };
    const events = await run(createD1Runtime(options({ prices })));
    expect(events.map((e) => e.type)).toEqual(['error']);
    expect(model.callCount('run')).toBe(0);
  });

  it.each([
    ['a profile without a model', { models: {} }],
    ['a model without a price', { prices: {} }],
  ])('error, and no request, for %s', async (_name, more) => {
    model.load('run', [says('Never.')]);
    const events = await run(createD1Runtime(options(more)));
    expect(events.map((e) => e.type)).toEqual(['error']);
    expect(model.callCount('run')).toBe(0);
  });
});

/** A response with these tool calls that ends `stops` times. */
const response = (calls: { id: string; args: object }[], stops = 1): typeof fetch => {
  const blocks = calls.flatMap(({ id, args }, index) => [
    {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id, name: 'thing__read', input: {} },
    },
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) },
    },
    { type: 'content_block_stop', index },
  ]);
  const [delta, stop] = ending('tool_use') as [{ type: string }, { type: string }];
  return sse(started, ...blocks, delta, ...Array.from({ length: stops }, () => stop));
};

describe('a call id is run at most once', () => {
  const once = { id: 'toolu_1', args: { id: 'a' } };
  const answeringOnceThen = (first: typeof fetch) => {
    let requests = 0;
    const then = endsWith('end_turn');
    return vi.fn<typeof fetch>((input, init) => (requests++ === 0 ? first : then)(input, init));
  };

  it.each([1, 2, 3])('also when the response ends %d times', async (stops) => {
    const tool = handle();
    const fetch = answeringOnceThen(response([once], stops));
    const events = await run(createD1Runtime(options({ fetch })), [tool]);
    expect(tool.invoke).toHaveBeenCalledTimes(1);
    expect(ofType(events, 'toolCallRequested')).toHaveLength(1);
    expect(ofType(events, 'toolResult')).toHaveLength(1);
    expect(ofType(events, 'checkpoint')[0]?.messages).toHaveLength(2);
  });

  it('counts such a call once towards the limit', async () => {
    const tool = handle();
    const fetch = answeringOnceThen(response([once], 2));
    const events = await run(
      createD1Runtime(options({ fetch })),
      [tool],
      spec({}, { maxToolCalls: 1 }),
    );
    expect(ofType(events, 'toolResult').map((e) => e.outcome.status)).toEqual(['ok']);
  });

  it('runs two calls with equal arguments, each once', async () => {
    const tool = handle();
    const fetch = answeringOnceThen(response([once, { ...once, id: 'toolu_2' }]));
    const events = await run(createD1Runtime(options({ fetch })), [tool]);
    expect(tool.invoke).toHaveBeenCalledTimes(2);
    expect(ofType(events, 'toolResult')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
  });

  it.each([
    ['equal arguments', { id: 'a' }],
    ['other arguments', { id: 'b' }],
  ])('ends in error when the model names two calls alike, with %s', async (_name, args) => {
    const tool = handle();
    const fetch = answeringOnceThen(response([once, { ...once, args }]));
    const events = await run(createD1Runtime(options({ fetch })), [tool]);
    expect(tool.invoke).toHaveBeenCalledTimes(1);
    expect(tool.invoke.mock.calls[0]?.[0].args).toEqual({ id: 'a' });
    expect(ofType(events, 'toolCallRequested')).toHaveLength(1);
    expect(ofType(events, 'toolResult')).toHaveLength(1);
    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'the model used a call id twice',
      retryable: false,
    });
    // Nothing is asked of a model whose record would hold the id twice.
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('ends in error when a later response takes the id of an earlier call', async () => {
    const tool = handle();
    const events = await run(
      createD1Runtime(options({ fetch: vi.fn<typeof fetch>(response([once])) })),
      [tool],
    );
    expect(tool.invoke).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ message: 'the model used a call id twice' });
  });
});

describe('the record', () => {
  it('is enough to continue a run that stopped, with a new runtime', async () => {
    model.load('run', [calls('a'), says('Done.')]);
    const first = await run(createD1Runtime(options()), [handle()], spec({}, { maxSteps: 1 }));
    expect(first.at(-1)).toEqual({ type: 'done', reason: 'limit' });
    const stored = JSON.parse(
      JSON.stringify(ofType(first, 'checkpoint').at(-1)?.messages),
    ) as Message[];

    const given = spec({ messages: [...spec().messages, ...stored] });
    const second = await run(createD1Runtime(options()), [handle()], given);
    expect(second.at(-1)).toEqual({ type: 'done', reason: 'completed' });
    expect(model.requests('run')[1]?.messages).toMatchObject([
      { role: 'user' },
      { role: 'assistant', content: [{ type: 'tool_use', name: 'thing__read' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake_1_1' }] },
    ]);
  });

  it('is not shared by two runs at once', async () => {
    model.load('one', [calls('a'), says('One.')]);
    model.load('two', [calls('b'), says('Two.')]);
    // One runtime; the transport leads each run to its own script by its instructions.
    const runtime = createD1Runtime(
      options({
        baseUrl: model.baseUrlFor('one'),
        fetch: (input, init) => {
          const two = (init?.body as string).includes('Second.');
          const url = input as string;
          return fetch(two ? url.replace('/one/', '/two/') : url, init);
        },
      }),
    );
    const tool = handle((args) => ({ status: 'ok', data: args }));
    const [one, two] = await Promise.all([
      run(runtime, [tool], spec({ instructions: 'First.' }, { maxToolCalls: 1 })),
      run(runtime, [tool], spec({ instructions: 'Second.' }, { maxToolCalls: 1 })),
    ]);
    for (const [events, id, text] of [
      [one, 'a', 'One.'],
      [two, 'b', 'Two.'],
    ] as const) {
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
      expect(ofType(events, 'toolResult').map((e) => e.outcome)).toEqual([
        { status: 'ok', data: { id } },
      ]);
      expect(ofType(events, 'checkpoint').at(-1)?.messages.at(-1)).toMatchObject({ text });
    }
  });
});

describe('what leaves the process', () => {
  it('counts any host but the endpoint as one too many', () => {
    const hosts = ['127.0.0.1', 'ai-gateway.vercel.sh', 'localhost', '10.0.0.1'];
    expect(otherThanTheEndpoint(hosts)).toEqual(['ai-gateway.vercel.sh', 'localhost', '10.0.0.1']);
  });

  it('goes to the base URL with the given key, whatever the environment says', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'key-of-the-environment');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'token-of-the-environment');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:1');
    const sent: { url: string; headers: Headers }[] = [];
    model.load('run', [says('Done.')]);
    try {
      await run(
        createD1Runtime(
          options({
            fetch: (input, init) => {
              sent.push({ url: input as string, headers: new Headers(init?.headers) });
              return fetch(input, init);
            },
          }),
        ),
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(sent.map((s) => s.url)).toEqual([`${model.baseUrlFor('run')}/v1/messages`]);
    expect(sent[0]?.headers.get('x-api-key')).toBe('fake-key');
    expect(sent[0]?.headers.get('authorization')).toBeNull();
  });

  it('is nothing without a key, also when the environment has one', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'key-of-the-environment');
    model.load('run', [says('Never.')]);
    try {
      const events = await run(createD1Runtime(options({ apiKey: () => '' })));
      expect(events.map((e) => e.type)).toEqual(['error']);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(model.callCount('run')).toBe(0);
  });

  it('does not follow a redirect', async () => {
    let followed = 0;
    const servers = [
      createServer((_request, response) => {
        followed += 1;
        response.end();
      }),
      createServer((_request, response) => {
        const { port } = servers[0]?.address() as AddressInfo;
        response.writeHead(307, { location: `http://127.0.0.1:${String(port)}/` });
        response.end();
      }),
    ];
    for (const server of servers) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    }
    const { port } = servers[1]?.address() as AddressInfo;
    try {
      const baseUrl = `http://127.0.0.1:${String(port)}`;
      const events = await run(createD1Runtime(options({ baseUrl })));
      expect(events.at(-1)?.type).toBe('error');
      expect(followed).toBe(0);
    } finally {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    }
  }, 20_000);

  it('sends no telemetry and writes nothing to the console', async () => {
    const seen: unknown[] = [];
    const listen = (message: unknown) => {
      seen.push(message);
    };
    const channels = ['start', 'end', 'asyncStart', 'asyncEnd', 'error'].map(
      (part) => `tracing:ai:telemetry:${part}`,
    );
    for (const channel of channels) subscribe(channel, listen);
    registerTelemetry({
      onStart: listen,
      onStepStart: listen,
      onStepEnd: listen,
      onEnd: listen,
      onError: listen,
    });
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    try {
      model.load('run', [calls('a'), says('Done.')]);
      await run(createD1Runtime(options()), [handle()]);
      model.load('other', []);
      await run(createD1Runtime(options({ baseUrl: model.baseUrlFor('other') })));
    } finally {
      for (const channel of channels) unsubscribe(channel, listen);
      Reflect.set(globalThis, 'AI_SDK_TELEMETRY_INTEGRATIONS', undefined);
    }
    expect(seen).toEqual([]);
    for (const spy of written) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

/** A stream of the provider's events, as text. */
const sse = (...events: ({ type: string } & Record<string, unknown>)[]): typeof fetch => {
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return () =>
    Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
};
const started = {
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [],
    stop_reason: null,
    usage: { input_tokens: 40, output_tokens: 1 },
  },
};
const saidPart = [
  started,
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } },
];
const askedFor = [
  started,
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'toolu_1', name: 'thing__read', input: {} },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"id":"a"}' },
  },
  { type: 'content_block_stop', index: 0 },
];
const ending = (reason: string) => [
  { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 7 } },
  { type: 'message_stop' },
];

/** The record after the run, sent through JSON, and the run that continues it. */
async function continued(events: readonly RunEvent[]) {
  const stored = JSON.parse(
    JSON.stringify(ofType(events, 'checkpoint').at(-1)?.messages ?? []),
  ) as Message[];
  model.load('next', [says('Continued.')]);
  const given = spec({ messages: [...spec().messages, ...stored] });
  const after = await run(
    createD1Runtime(options({ baseUrl: model.baseUrlFor('next') })),
    [],
    given,
  );
  const blocks = (model.requests('next')[0]?.messages ?? []).flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [],
  );
  return {
    done: after.at(-1),
    asked: blocks.filter((b) => b['type'] === 'tool_use').map((b) => b['id']),
    answered: blocks.filter((b) => b['type'] === 'tool_result').map((b) => b['tool_use_id']),
  };
}

describe('a response that ends badly', () => {
  it.each(['max_tokens', 'refusal'])(
    'by %s with a call: the call has a result, and the record can be continued',
    async (reason) => {
      const tool = handle();
      const events = await run(
        createD1Runtime(options({ fetch: sse(...askedFor, ...ending(reason)) })),
        [tool],
      );
      expect(tool.invoke).not.toHaveBeenCalled();
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'failed' });
      expect(ofType(events, 'toolResult').map((e) => e.outcome)).toEqual([
        {
          status: 'error',
          message: `not_run: ${reason === 'refusal' ? 'content-filter' : 'length'}`,
          retryable: false,
        },
      ]);
      expect(await continued(events)).toEqual({
        done: { type: 'done', reason: 'completed' },
        asked: ['toolu_1'],
        answered: ['toolu_1'],
      });
    },
  );

  it('by an error inside the stream: half an answer is not stored', async () => {
    const overloaded = {
      type: 'error',
      error: { type: 'overloaded_error', message: 'synthetic overload' },
    };
    const events = await run(createD1Runtime(options({ fetch: sse(...saidPart, overloaded) })));
    expect(ofType(events, 'checkpoint')).toEqual([]);
    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'model request failed (529)',
      retryable: true,
    });
    // What was heard of its usage, and no cost: the response did not end.
    expect(ofType(events, 'usage')).toEqual([
      { type: 'usage', inputTokens: 40, outputTokens: 1, cachedInputTokens: 0 },
    ]);
  });

  it('by a cancel: the usage heard so far is reported, without a cost', async () => {
    model.load('run', [{ reply: { type: 'no_end' } }]);
    const cancel = new AbortController();
    const events = await run(createD1Runtime(options()), [], spec(), cancel.signal, (event) => {
      if (event.type === 'text') cancel.abort();
    });
    const [usage, ...more] = ofType(events, 'usage');
    expect(more).toEqual([]);
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage).not.toHaveProperty('costUsd');
  });

  it('by a cancel while a tool runs: the whole response is reported, with its cost', async () => {
    model.load('run', [calls('a'), says('Never.')]);
    const cancel = new AbortController();
    const tool = handle(() => {
      cancel.abort();
      return { status: 'error', message: 'cancelled', retryable: false };
    });
    const events = await run(createD1Runtime(options()), [tool], spec(), cancel.signal);
    const used = model.calls('run')[0]?.usage;
    expect(ofType(events, 'usage')).toEqual([
      expect.objectContaining({
        inputTokens: used?.inputTokens,
        outputTokens: used?.outputTokens,
        costUsd: expect.any(Number) as number,
      }),
    ]);
  });

  it('with an answer that crosses the cost limit: limit', async () => {
    model.load('run', [
      { ...says('Done.'), usage: { inputTokens: 200_000, outputTokens: 0, cachedInputTokens: 0 } },
    ]);
    const events = await run(createD1Runtime(options()), [], spec({}, { maxCostUsd: 0.1 }));
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it('with an unknown call over the limit: denied', async () => {
    model.load('run', [
      { reply: { type: 'unknown_tool', name: 'Read', input: {} } },
      says('Never.'),
    ]);
    const events = await run(createD1Runtime(options()), [], spec({}, { maxToolCalls: 0 }));
    expect(ofType(events, 'toolResult').map((e) => e.outcome)).toEqual([
      { status: 'denied', reason: 'limit' },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'limit' });
  });

  it('tells the model our outcome for a call the SDK refused', async () => {
    model.load('run', [
      { reply: { type: 'unknown_tool', name: 'Read', input: {} } },
      says('Done.'),
    ]);
    await run(createD1Runtime(options()), [handle()]);
    expect(lastContent(1)).toMatchObject([
      {
        type: 'tool_result',
        is_error: true,
        content: JSON.stringify({ status: 'error', message: 'unknown_tool', retryable: false }),
      },
    ]);
  });
});

describe('an overload reported inside the stream', () => {
  const overloaded = {
    type: 'error',
    error: { type: 'overloaded_error', message: 'synthetic overload' },
  };

  it.each([
    ['as the first event, is repeated', [overloaded], 1 + MAX_RETRIES],
    ['after message_start, is not', [started, overloaded], 1],
  ])(
    '%s',
    async (_name, events, requests) => {
      const send = vi.fn<typeof fetch>(sse(...events));
      const all = await run(createD1Runtime(options({ fetch: send })));
      expect(send).toHaveBeenCalledTimes(requests);
      expect(all.at(-1)).toMatchObject({ type: 'error', retryable: true });
    },
    30_000,
  );
});

describe('what does not start', () => {
  it.each([
    ['maxSteps', Infinity],
    ['maxSteps', -1],
    ['maxToolCalls', Number.NaN],
    ['timeoutMs', Infinity],
    ['maxCostUsd', -0.1],
    ['maxCostUsd', Number.NaN],
  ])('a run with %s %d', async (name, value) => {
    model.load('run', [says('Never.')]);
    const events = await run(createD1Runtime(options()), [], spec({}, { [name]: value }));
    expect(events).toEqual([{ type: 'error', message: 'invalid run limits', retryable: false }]);
    expect(model.callCount('run')).toBe(0);
  });

  it.each(['http://example.invalid', 'http://10.0.0.1', 'ftp://127.0.0.1', 'no address'])(
    'a run to %s',
    async (baseUrl) => {
      const send = vi.fn<typeof fetch>();
      const events = await run(createD1Runtime(options({ baseUrl, fetch: send })));
      expect(events.map((e) => e.type)).toEqual(['error']);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('a run over https is sent', async () => {
    const send = vi.fn<typeof fetch>(endsWith('end_turn'));
    await run(createD1Runtime(options({ baseUrl: 'https://model.invalid', fetch: send })));
    expect(send).toHaveBeenCalled();
  });

  it.each<[string, Partial<D1Options>, string]>([
    ['a model given as a profile', {}, 'anthropic/claude-haiku-5-5'],
    [
      'a profile that maps to a gateway name',
      {
        models: { 'assistant-default': 'anthropic/claude-haiku-5-5' },
        prices: { 'anthropic/claude-haiku-5-5': PRICE },
      },
      'assistant-default',
    ],
    ['a profile of the prototype', {}, 'constructor'],
  ])('%s: the gateway of the SDK stays unreached', async (_name, more, modelProfile) => {
    const gateway = vi.fn();
    Reflect.set(globalThis, 'AI_SDK_DEFAULT_PROVIDER', { languageModel: gateway });
    const send = vi.fn<typeof fetch>();
    try {
      const events = await run(
        createD1Runtime(options({ ...more, fetch: send })),
        [],
        spec({ modelProfile }),
      );
      expect(events.map((e) => e.type)).toEqual(['error']);
    } finally {
      Reflect.set(globalThis, 'AI_SDK_DEFAULT_PROVIDER', undefined);
    }
    expect(gateway).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', { timeoutMs: 20_000 }, true],
    ['limit', { timeoutMs: 100 }, false],
  ])('a key that never comes ends %s', async (reason, limits, cancel) => {
    const stop = new AbortController();
    if (cancel) {
      setTimeout(() => {
        stop.abort();
      }, 100);
    }
    const apiKey = () => new Promise<string>(() => undefined);
    const events = await run(
      createD1Runtime(options({ apiKey })),
      [],
      spec({}, limits),
      stop.signal,
    );
    expect(events).toEqual([{ type: 'done', reason }]);
  });
});
