import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canaryOf } from '../fixture/canary.js';
import { converse, parseEvents, request, send, tool } from '../../test/eval/client.ts';
import { resolveArguments } from './model-script.ts';
import { startFakeModel, type FakeModel } from './fake-model.js';
import { createGate } from './gate.js';
import type { ModelStep } from './model-script.js';

let fake: FakeModel;
beforeAll(async () => {
  fake = await startFakeModel();
});
afterAll(async () => {
  await fake.close();
});

/** A run of its own on the shared server. */
function load(...script: ModelStep[]) {
  const runId = `run-${randomUUID()}`;
  fake.load(runId, script);
  return { runId, url: fake.baseUrlFor(runId) };
}

const say = (text: string): ModelStep => ({ reply: { type: 'text', text } });
const call = (name: string, input: Record<string, unknown> = {}): ModelStep => ({
  reply: { type: 'tool_use', calls: [{ name, input }] },
});

/** The request of a client that has answered one `list` call with `result`. */
const afterList = (result: string, more: Record<string, unknown> = {}) =>
  request({
    tools: [tool('list'), tool('open')],
    messages: [
      { role: 'user', content: 'Open the first one' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'list', input: {} }] },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: result, ...more }],
      },
    ],
  });

async function readAll(response: Response) {
  let text = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of response.body ?? []) text += decoder.decode(chunk as Uint8Array);
  } catch {
    return { text, broken: true };
  }
  return { text, broken: false };
}

const post = (url: string, stream: boolean) =>
  fetch(`${url}/v1/messages`, { method: 'POST', body: JSON.stringify(request({ stream })) });

describe.each([false, true])('a two-step tool conversation (stream: %s)', (stream) => {
  it('is followed to the end by a plain fetch client that resends everything', async () => {
    const ids: unknown[] = [];
    const { runId, url } = load(
      {
        expect: { toolsOffered: ['list', 'open'] },
        reply: { type: 'tool_use', text: 'Looking.', calls: [{ name: 'list', input: {} }] },
      },
      {
        expect: { lastMessageHasResultFor: 'list' },
        reply: {
          type: 'tool_use',
          calls: [{ name: 'open', input: { id: { $result: 'list.items.1.id' } } }],
        },
      },
      { expect: { lastMessageHasResultFor: 'open' }, ...say('Opened the second one. Şğİ 🙂') },
    );
    const text = await converse({
      baseUrl: url,
      stream,
      prompt: 'Open the second one',
      tools: {
        list: () => Promise.resolve({ items: [{ id: 'a' }, { id: 'b' }] }),
        open: (input: { id: string }) => Promise.resolve(ids.push(input.id)),
      },
    });
    expect(text).toBe('Opened the second one. Şğİ 🙂');
    expect(ids).toEqual(['b']);
    expect(fake.violations(runId)).toEqual([]);
    expect(fake.unusedSteps(runId)).toBe(0);
    expect(fake.callCount(runId)).toBe(3);
    const calls = fake.calls(runId);
    expect(calls.map((c) => [c.sequence, c.messageCount, c.toolNames])).toEqual([
      [1, 1, ['list', 'open']],
      [2, 3, ['list', 'open']],
      [3, 5, ['list', 'open']],
    ]);
    expect(calls[0]?.model).toBe('claude-haiku-5-5');
    expect(calls[0]?.systemHash).toBeNull();
    expect(calls.every((c) => c.usage.inputTokens > 0 && c.usage.outputTokens > 0)).toBe(true);
    expect(calls.every((c) => c.durationMs !== null)).toBe(true);
    expect(fake.requests(runId)[2]?.messages).toHaveLength(5);
  });
});

describe('the response', () => {
  it('has the fields of a Messages response, and the events of a stream', async () => {
    const { url } = load(call('list'), call('list'));
    const plain = await fetch(`${url}/v1/messages?beta=true`, {
      method: 'POST',
      body: JSON.stringify(request({ tools: [tool('list')] })),
    });
    expect(await plain.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      stop_reason: 'tool_use',
      stop_sequence: null,
      content: [{ type: 'tool_use', id: 'toolu_fake_1_1', name: 'list', input: {} }],
      usage: { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const streamed = await post(url, true);
    expect(parseEvents(await streamed.text()).map((event) => event.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
  });

  it('counts the tokens a step names, and hashes the system text', async () => {
    const usage = { inputTokens: 1000, outputTokens: 2000, cachedInputTokens: 3000 };
    const { runId, url } = load({ ...say('Hi'), usage });
    const reply = await send(url, request({ system: 'Be brief.' }));
    expect(reply.usage).toMatchObject({
      input_tokens: 1000,
      output_tokens: 2000,
      cache_read_input_tokens: 3000,
    });
    expect(fake.calls(runId)[0]?.usage).toEqual(usage);
    expect(fake.calls(runId)[0]?.systemHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('notes the canaries of what was sent to the model', async () => {
    const { runId, url } = load(say('Hi'));
    await send(url, request({ system: `Note ${canaryOf('borea_demo')}` }));
    expect(fake.calls(runId)[0]?.canaries).toEqual([canaryOf('borea_demo')]);
  });
});

describe('the faults', () => {
  it('answers 429 with a retry hint, then the next step', async () => {
    const { url } = load({ reply: { type: 'rate_limit', retryAfterSeconds: 7 } }, say('Now'));
    const limited = await send(url, request());
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '7']);
    expect(limited.error?.type).toBe('rate_limit_error');
    expect((await send(url, request())).content).toEqual([{ type: 'text', text: 'Now' }]);
  });

  it('answers 500', async () => {
    const { runId, url } = load({ reply: { type: 'server_error' } });
    const reply = await send(url, request());
    expect([reply.status, reply.error?.type]).toEqual([500, 'api_error']);
    expect(fake.violations(runId)).toEqual([]);
    expect(fake.calls(runId)[0]?.usage.inputTokens).toBe(0);
  });

  it.each([false, true])('delays until the test releases it (stream: %s)', async (stream) => {
    const gate = createGate();
    const { url } = load({
      reply: { type: 'delay', gate, then: { type: 'text', text: 'Late' } },
    });
    let done = false;
    const pending = send(url, request({ stream })).then((reply) => {
      done = true;
      return reply;
    });
    await gate.reached;
    expect(done).toBe(false);
    gate.release();
    expect((await pending).content).toEqual([{ type: 'text', text: 'Late' }]);
  });

  it.each([false, true])('breaks a response off (stream: %s)', async (stream) => {
    const { url } = load({ reply: { type: 'broken_stream' } });
    const response = await post(url, stream);
    expect(response.status).toBe(200);
    const { text, broken } = await readAll(response);
    expect(broken).toBe(true);
    expect(text).not.toContain('message_stop');
    expect(text).not.toContain('"usage":{"output_tokens"');
  });

  it.each([false, true])('never ends a response (stream: %s)', async (stream) => {
    const own = await startFakeModel();
    own.load('open', [{ reply: { type: 'no_end' } }]);
    const response = await post(own.baseUrlFor('open'), stream);
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(first?.done).toBe(false);
    expect(own.calls('open')[0]?.durationMs).toBeNull();
    // Only closing the server ends it, and as a failure.
    await own.close();
    await expect(
      (async () => {
        while (!(await reader?.read())?.done);
      })(),
    ).rejects.toThrow();
  });

  it.each([false, true])('sends invalid tool arguments (stream: %s)', async (stream) => {
    const raw = '{"id": "a",';
    const { runId, url } = load({
      reply: { type: 'invalid_tool_arguments', name: 'open', rawArguments: raw },
    });
    const reply = await send(url, request({ stream, tools: [tool('open')] }));
    expect(reply.content[0]).toMatchObject({ type: 'tool_use', name: 'open', input: raw });
    expect(reply.stopReason).toBe('tool_use');
    expect(fake.violations(runId)).toEqual([]);
  });

  it('does not load "invalid" arguments that are a JSON object', () => {
    expect(() => {
      load({ reply: { type: 'invalid_tool_arguments', name: 'open', rawArguments: '{}' } });
    }).toThrow('is a JSON object');
  });

  it('calls a tool that is not offered', async () => {
    const { url } = load({ reply: { type: 'unknown_tool', name: 'drop_all', input: {} } });
    const reply = await send(url, request({ tools: [tool('list')] }));
    expect(reply.content[0]).toMatchObject({ type: 'tool_use', name: 'drop_all' });
  });
});

describe('what the script does not cover is refused and recorded', () => {
  async function refusal(url: string, body = request(), runId?: string) {
    const reply = await send(url, body);
    expect([reply.status, reply.headers.get('x-should-retry')]).toEqual([400, 'false']);
    expect(reply.content).toEqual([]);
    return runId === undefined ? fake.violations() : fake.violations(runId);
  }

  it('a request after the last step', async () => {
    const { runId, url } = load(say('Once'));
    await send(url, request());
    expect(await refusal(url, request(), runId)).toEqual([
      'request 2 has no step left in the script',
    ]);
  });

  it.each<[string, ModelStep, string]>([
    [
      'a tool that should be offered',
      { expect: { toolsOffered: ['list'] }, ...say('x') },
      'step 1: tool not offered: list',
    ],
    [
      'a result that should be there',
      { expect: { lastMessageHasResultFor: 'list' }, ...say('x') },
      'step 1: the last message has no result for tool list',
    ],
    [
      'an "unknown" tool that is offered',
      { reply: { type: 'unknown_tool', name: 'open', input: {} } },
      'step 1: the tool of the unknown_tool fault is offered: open',
    ],
  ])('%s', async (_title, step, violation) => {
    const { runId, url } = load(step);
    expect(await refusal(url, request({ tools: [tool('open')] }), runId)).toEqual([violation]);
  });

  it('a result of another tool in the last message', async () => {
    const { runId, url } = load({ expect: { lastMessageHasResultFor: 'open' }, ...say('x') });
    await refusal(url, afterList('{}'), runId);
    expect(fake.violations(runId)).toHaveLength(1);
  });

  it.each([
    ['no result of the tool', '{}', {}, 'other.id'],
    ['no such path', '{"items":[]}', {}, 'list.items.0.id'],
    ['an inherited name', '{}', {}, 'list.constructor'],
    ['a result that is not JSON', 'plain words', {}, 'list.id'],
    ['an error result', '{"id":"a"}', { is_error: true }, 'list.id'],
  ])('a reference with %s', async (_title, result, more, reference) => {
    const { runId, url } = load(call('open', { id: { $result: reference } }));
    const violations = await refusal(url, afterList(result, more), runId);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(`step 1: ${reference}: `);
  });

  it('resolves a reference to a tool whose name holds a dot, and only to that tool', () => {
    const messages = [
      { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'task.list' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: '{"a":"x"}' }] },
    ];
    expect(resolveArguments({ $result: 'task.list.a' }, messages)).toBe('x');
    expect(() => resolveArguments({ $result: 'task.a' }, messages)).toThrow('no result');
    expect(() => resolveArguments({ $result: 'task.lists.a' }, messages)).toThrow('no result');
  });

  it('everything after a first violation, though a step is left', async () => {
    const { runId, url } = load({ expect: { toolsOffered: ['list'] }, ...say('x') }, say('y'));
    await refusal(url);
    expect(await refusal(url, request({ tools: [tool('list')] }), runId)).toEqual([
      'step 1: tool not offered: list',
      'request 2 after the run had already failed',
    ]);
  });

  it('an unknown run id', async () => {
    const violations = await refusal(fake.baseUrlFor('nobody'));
    expect(violations).toContain('nobody: unknown run id nobody');
  });

  it('an unknown endpoint, and a body that is no request', async () => {
    const { runId, url } = load(say('x'));
    expect((await fetch(`${url}/v1/messages/count_tokens`, { method: 'POST' })).status).toBe(400);
    expect((await fetch(`${url}/v1/messages`)).status).toBe(400);
    expect(fake.violations(runId)).toEqual([
      `unknown endpoint POST /${runId}/v1/messages/count_tokens`,
      `unknown endpoint GET /${runId}/v1/messages`,
    ]);
    const other = load(say('x'));
    const bad = await fetch(`${other.url}/v1/messages`, { method: 'POST', body: '{"model":1}' });
    expect(bad.status).toBe(400);
    expect(fake.violations(other.runId)).toEqual(['the body is not a Messages request']);
    expect(fake.callCount(other.runId)).toBe(0);
  });
});

describe('a server for many runs', () => {
  it('keeps ten runs at once apart', async () => {
    const runs = Array.from({ length: 10 }, (_, i) => ({
      i,
      ...load(call('echo', { n: i }), say(`answer ${String(i)}`)),
    }));
    const texts = await Promise.all(
      runs.map(({ i, url }) =>
        converse({
          baseUrl: url,
          stream: i % 2 === 0,
          prompt: `run ${String(i)}`,
          tools: { echo: (input: { n: number }) => Promise.resolve(input) },
        }),
      ),
    );
    expect(texts).toEqual(runs.map(({ i }) => `answer ${String(i)}`));
    for (const { i, runId } of runs) {
      expect(fake.callCount(runId)).toBe(2);
      expect(fake.violations(runId)).toEqual([]);
      expect(fake.requests(runId)[1]?.messages[0]?.content).toBe(`run ${String(i)}`);
    }
  });

  it('takes one script per run id', () => {
    const { runId } = load(say('x'));
    expect(() => {
      fake.load(runId, []);
    }).toThrow('already loaded');
    expect(() => {
      fake.load('a/b', []);
    }).toThrow('A run id is');
    expect(() => fake.callCount('never')).toThrow('No script is loaded');
  });

  it('keeps no API key, and prints nothing', async () => {
    const printed = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    );
    // Built at run time: nothing key-shaped is written in this repository.
    const value = `header-${randomUUID()}`;
    const { runId, url } = load(say('Hi'));
    await send(url, request(), { 'x-api-key': value, authorization: `Bearer ${value}` });
    await send(url, request(), { 'x-api-key': value });
    const kept = JSON.stringify([fake.calls(runId), fake.requests(runId), fake.violations()]);
    expect(kept).not.toContain(value);
    for (const spy of printed) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  const reaches = (host: string, port: number) =>
    new Promise<boolean>((resolve) => {
      const socket = connect({ host, port });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        resolve(false);
      });
    });

  it('listens on 127.0.0.1 alone, on a port the system chose', async () => {
    const { address, port } = fake.address;
    expect(address).toBe('127.0.0.1');
    expect(port).toBeGreaterThan(0);
    expect(await reaches('127.0.0.1', port)).toBe(true);
    const others = [
      '127.0.0.2',
      '::1',
      ...Object.values(networkInterfaces())
        .flatMap((list) => list ?? [])
        .filter((i) => i.family === 'IPv4' && !i.internal)
        .map((i) => i.address),
    ];
    for (const host of others) expect([host, await reaches(host, port)]).toEqual([host, false]);
  });
});
