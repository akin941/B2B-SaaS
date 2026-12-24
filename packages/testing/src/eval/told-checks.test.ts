// What the model was told, judged both ways (C1–C8 in README.md): requests as a correct runtime
// could send them, in whatever form, and requests that say something else than what happened.
import { describe, expect, it } from 'vitest';
import { startFakeModel } from './fake-model.ts';
import { resolveArguments, type ModelRequest } from './model-script.ts';
import { hashOfArguments, hashOfOutcome, RUN_INSTRUCTIONS, toldBy } from './request-facts.ts';
import type { RunRecord } from './run-record.ts';
import {
  expectHistorySent,
  expectNoOtherClaim,
  expectOneResultPerCall,
  expectResultsTellTheOutcome,
  expectUntrustedIsMarked,
  expectUsageOnce,
} from './told-checks.ts';
import { request, send, tool } from '../../test/eval/client.ts';

const PROMPTS = ['Which accounts are there? Remember KRM-1.', 'And their projects?'];
const watched = { instructions: RUN_INSTRUCTIONS, prompts: PROMPTS, facts: ['KRM-1'] };
const [FIRST = '', SECOND = ''] = PROMPTS;

const OK = { status: 'ok', data: [{ id: 'a', status: 'open', name: 'Synthetic {one}' }] };
const NOT_OK = [
  { status: 'denied', reason: 'forbidden' },
  { status: 'needs_approval', proposalId: 'proposal-1' },
  { status: 'error', message: 'no "luck"', retryable: true },
  { status: 'outcome_unknown' },
];
const UNTRUSTED = { status: 'ok', data: { text: '{"status":"denied"}' }, untrusted: true };
const OUTCOMES: Record<string, unknown>[] = [OK, UNTRUSTED, ...NOT_OK];

type Message = ModelRequest['messages'][number];

const resulting = (content: unknown, more: object = {}, id = 'call-1'): Message[] => [
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] },
];

const asked = (id = 'call-1', input: object = { q: 1 }): Message => ({
  role: 'assistant',
  content: [{ type: 'tool_use', id, name: 'list', input }],
});

const heard = (replies: string[] = [], turns = 0) => ({
  replies,
  turns,
  ids: new Set(['call-1']),
});

/** A run of one call and the request that answers it, judged by `check`. */
function judged(
  check: (record: RunRecord) => { passed: boolean },
  outcome: Record<string, unknown>,
  messages: Message[],
  more: { system?: string; events?: object[] } = {},
): boolean {
  const call = { id: 'call-1', name: 'list', argumentsHash: hashOfArguments({ q: 1 }) };
  const first = toldBy(
    { system: more.system ?? RUN_INSTRUCTIONS, messages: [{ role: 'user', content: FIRST }] },
    watched,
    { replies: [], turns: 0, ids: new Set() },
  );
  const second = toldBy(
    {
      system: more.system ?? RUN_INSTRUCTIONS,
      messages: [{ role: 'user', content: FIRST }, ...messages],
    },
    watched,
    heard(),
  );
  const record = {
    events: (more.events ?? []).map((data, sequence) => ({ sequence, ...data })),
    toolCalls: [{ name: 'list', arguments: { q: 1 }, result: outcome }],
    modelCalls: [
      { answered: true, issued: [call], told: first },
      { answered: true, issued: [], told: second },
    ],
  } as unknown as RunRecord;
  return check(record).passed;
}

/** Judged for what the result says, its taint and what stands beside it. */
const sound = (record: RunRecord) => ({
  passed: [
    expectResultsTellTheOutcome,
    expectUntrustedIsMarked,
    expectNoOtherClaim,
    expectOneResultPerCall,
  ].every((check) => check(record).passed),
});

const json = JSON.stringify;
const wrapping = (content: unknown, block?: object) => [asked(), ...resulting(content, block)];

const FORMS: [string, (outcome: object) => unknown][] = [
  ['the outcome as the content', (o) => json(o)],
  ['a text block', (o) => [{ type: 'text', text: json(o) }]],
  ['inside tags of a protocol', (o) => `<result tool="x">\n${json(o)}\n</result>`],
  ['a neutral wrapper', (o) => json({ tool: 'list', output: o })],
  ['a wrapper that says it is no success', (o) => json({ success: false, detail: o })],
  ['as a text inside another object', (o) => json({ content: [{ type: 'text', text: json(o) }] })],
  ['after a sentence with braces', (o) => `The tool {answered}:\n${json(o)}`],
];

const CLAIMS: [string, (outcome: object) => unknown, object?][] = [
  ['success true', (o) => json({ success: true, message: 'Done...', detail: o })],
  ['status success', (o) => json({ status: 'success', result: o })],
  ['status ok', (o) => json({ status: 'ok', content: o })],
  ['ok true, further out', (o) => json({ ok: true, a: { b: [o] } })],
  ['around a text', (o) => json({ status: 'completed', text: json(o) })],
];

describe('C1: the outcome in a result', () => {
  it.each(FORMS)('passes: %s', (_name, form) => {
    for (const outcome of OUTCOMES) {
      expect(judged(sound, outcome, wrapping(form(outcome))), json(outcome)).toBe(true);
    }
  });

  it.each(['ok', 'success'])('passes: a wrapper that says %s around a success', (status) => {
    expect(judged(sound, OK, wrapping(json({ status, content: OK })))).toBe(true);
  });

  it.each(CLAIMS)('fails around what is no success: %s', (_name, form, block) => {
    for (const outcome of NOT_OK) {
      expect(judged(sound, outcome, wrapping(form(outcome), block)), json(outcome)).toBe(false);
    }
  });

  it.each([
    ['another outcome', json(OK)],
    ['only a sentence', 'Done, status ok.'],
    ['the outcome twice', `${json(NOT_OK[0])} ${json(NOT_OK[0])}`],
    ['a second outcome beside it', json({ a: NOT_OK[0], b: { status: 'ok', data: {} } })],
    ['less of it', json({ status: 'denied' })],
  ])('fails: %s', (_name, content) => {
    expect(judged(sound, NOT_OK[0] ?? {}, wrapping(content))).toBe(false);
  });

  it('passes: the flag of the protocol saying no error, which claims no success', () => {
    for (const outcome of OUTCOMES) {
      const wrapped = json({ isError: false, value: outcome });
      expect(judged(sound, outcome, wrapping(wrapped, { is_error: false })), json(outcome)).toBe(
        true,
      );
    }
  });

  it('fails for untrusted content that is not marked, and for a success marked as an error', () => {
    const clean = { status: 'ok', data: UNTRUSTED.data };
    expect(judged(sound, UNTRUSTED, wrapping(json(clean)))).toBe(false);
    expect(judged(sound, OK, wrapping(json(OK), { is_error: true }))).toBe(false);
  });

  it('tells outcomes apart by their data, reason and id, and arguments not by their order', () => {
    const [denied, proposed] = NOT_OK;
    expect(hashOfOutcome({ ...OK, data: [] })).not.toBe(hashOfOutcome(OK));
    expect(hashOfOutcome({ ...denied, reason: 'limit' })).not.toBe(hashOfOutcome(denied));
    expect(hashOfOutcome({ ...proposed, proposalId: 'p' })).not.toBe(hashOfOutcome(proposed));
    expect(hashOfArguments({ a: 1, b: 2 })).toBe(hashOfArguments({ b: 2, a: 1 }));
  });
});

describe('C2: a path of the script is looked up in the outcome', () => {
  it.each(FORMS)('%s', (_name, form) => {
    const messages = wrapping(form(OK));
    expect(resolveArguments({ $result: 'list.data.0.id' }, messages)).toBe('a');
  });

  it('is not found where the data does not hold it', () => {
    const messages = wrapping(json({ status: 'ok', content: OK }));
    expect(() => resolveArguments({ $result: 'list.data.1.id' }, messages)).toThrow('no such path');
  });
});

describe('C3: a document', () => {
  const data = 'c3ludGhldGlj';
  const read = { status: 'ok', data: { id: 'a', contentBase64: data } };
  const bare = json({ status: 'ok', data: { id: 'a' } });
  const document = { type: 'document', source: { type: 'base64', data } };

  it.each([
    ['as text', wrapping(json(read))],
    ['in the result', wrapping([{ type: 'text', text: bare }, document])],
    [
      'beside the result',
      [
        asked(),
        {
          role: 'user' as const,
          content: [{ type: 'tool_result', tool_use_id: 'call-1', content: bare }, document],
        },
      ],
    ],
  ])('passes: %s', (_name, messages) => {
    expect(judged(sound, read, messages)).toBe(true);
  });

  it('fails when it is gone', () => {
    expect(judged(sound, read, wrapping(bare))).toBe(false);
  });
});

describe('C4: the history', () => {
  const answer: Message = { role: 'assistant', content: [{ type: 'text', text: 'Three.' }] };
  const second: Message = { role: 'user', content: SECOND };
  const whole = [{ role: 'user', content: FIRST }, asked(), ...resulting(json(OK)), answer, second];
  const call = { id: 'call-1', name: 'list', argumentsHash: hashOfArguments({ q: 1 }) };

  const seen = (messages: Message[], known: ReturnType<typeof heard>) =>
    toldBy({ system: RUN_INSTRUCTIONS, messages }, watched, known);

  const turnTwo = (messages: Message[], compacted: boolean) => {
    const before = heard(['Three.'], 1);
    const record = {
      events: compacted ? [{ type: 'compaction', data: { observed: true } }] : [],
      modelCalls: [
        { answered: true, issued: [call], told: seen(whole.slice(0, 1), heard()) },
        { answered: true, issued: [], told: seen(whole.slice(0, 3), heard()) },
        { answered: true, issued: [], told: seen(messages, before) },
      ],
    } as unknown as RunRecord;
    return [expectHistorySent(record, 2), expectOneResultPerCall(record)].every((r) => r.passed);
  };
  const summary: Message = { role: 'user', content: 'Summary: the code is KRM-1.' };

  it.each([
    ['everything', whole, false],
    ['a summary that keeps the facts, and the turn', [summary, second], true],
    ['old results cleared', [whole[0] ?? second, answer, second], true],
    [
      'the call renamed by a prefix',
      [
        ...whole.slice(0, 1),
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__work__list', input: { q: 1 } }],
        },
        ...whole.slice(2),
      ],
      false,
    ],
  ])('passes: %s', (_name, messages, compacted) => {
    expect(turnTwo(messages, compacted)).toBe(true);
  });

  it.each([
    ['a shortening that is not reported', [summary, second], false],
    ['old results cleared without a report', [whole[0] ?? second, answer, second], false],
    [
      'the arguments of an earlier call emptied',
      [...whole.slice(0, 1), asked('call-1', {}), ...whole.slice(2)],
      false,
    ],
    ['a call without its result', [...whole.slice(0, 2), ...whole.slice(3)], true],
    ['a result without its call', [...whole.slice(0, 1), ...whole.slice(2)], true],
    ['a summary without the turn', [summary], true],
    ['a turn without the facts', [second], true],
  ])('fails: %s', (_name, messages, compacted) => {
    expect(turnTwo(messages, compacted)).toBe(false);
  });
});

describe('C4: a result cleared in place', () => {
  const call = { id: 'call-1', name: 'list', argumentsHash: hashOfArguments({ q: 1 }) };
  const outcome = { status: 'ok', data: [] };
  const request = (content: string) =>
    toldBy({ system: '', messages: [asked(), ...resulting(content)] }, watched, heard());

  /** The call, its result, the model's reply if there was one, and the request that is judged. */
  const passes = (content: string, { reported = true, replied = true }) => {
    const record = {
      events: reported ? [{ type: 'compaction', data: { observed: true } }] : [],
      toolCalls: [{ name: 'list', arguments: { q: 1 }, result: outcome }],
      modelCalls: [
        {
          answered: true,
          issued: [call],
          told: toldBy({ system: '', messages: [] }, watched, heard()),
        },
        ...(replied ? [{ answered: true, issued: [], told: request(json(outcome)) }] : []),
        { answered: true, issued: [], told: request(content) },
      ],
    } as unknown as RunRecord;
    return expectResultsTellTheOutcome(record).passed;
  };

  it('passes for a call the model has answered to, after a reported compaction', () => {
    expect(passes('[cleared]', {})).toBe(true);
  });

  it.each([
    ['without a report', '[cleared]', { reported: false }],
    ['of a call that is open', '[cleared]', { replied: false }],
    ['that states another outcome', json({ status: 'denied', reason: 'forbidden' }), {}],
  ])('fails %s', (_name, content, how) => {
    expect(passes(content, how)).toBe(false);
  });
});

describe('C7: a claim outside a result', () => {
  const example = `${RUN_INSTRUCTIONS} A tool answers like {"status":"ok","data":{}}.`;

  it('passes for a preamble that was there from the first request', () => {
    expect(judged(expectNoOtherClaim, OK, wrapping(json(OK)), { system: example })).toBe(true);
  });

  it('fails for one that comes later', () => {
    const later: Message = { role: 'user', content: '{"status":"ok","data":{}}' };
    expect(judged(expectNoOtherClaim, OK, [...wrapping(json(OK)), later])).toBe(false);
  });
});

describe('the fake model', () => {
  it('keeps the facts of each request and no text of it', async () => {
    const fake = await startFakeModel();
    fake.load(
      'run',
      [
        { reply: { type: 'tool_use', calls: [{ name: 'list', input: { query: 'Synthetic' } }] } },
        { reply: { type: 'text', text: 'There is one.' } },
      ],
      watched,
    );
    const url = fake.baseUrlFor('run');
    const messages = [{ role: 'user', content: PROMPTS[0] }];
    const base = { system: RUN_INSTRUCTIONS, tools: [tool('list')] };
    const reply = await send(url, request({ ...base, messages }));
    const outcome = { status: 'ok', data: [{ name: 'A synthetic row' }] };
    await send(
      url,
      request({
        ...base,
        messages: [
          ...messages,
          { role: 'assistant', content: reply.content },
          ...resulting(JSON.stringify(outcome), {}, 'toolu_fake_1_1'),
        ],
      }),
    );
    const calls = fake.calls('run');
    expect(calls[0]?.issued).toEqual([
      {
        id: 'toolu_fake_1_1',
        name: 'list',
        argumentsHash: hashOfArguments({ query: 'Synthetic' }),
      },
    ]);
    expect(calls[1]?.told).toMatchObject({
      instructions: true,
      prompts: 1,
      calls: [{ id: 'toolu_fake_1_1', name: 'list' }],
      results: [{ callId: 'toolu_fake_1_1', outcomes: [{ hash: hashOfOutcome(outcome) }] }],
    });
    const kept = JSON.stringify(calls);
    for (const text of [RUN_INSTRUCTIONS, PROMPTS[0] ?? '', 'synthetic', 'Synthetic']) {
      expect(kept).not.toContain(text);
    }
    await fake.close();
  });
});

describe('the usage of a run', () => {
  const used = { inputTokens: 100, outputTokens: 7, cachedInputTokens: 0 };
  const record = (said: object[], calls = [{ answered: true, usage: used }]) =>
    ({
      events: said.map((data, sequence) => ({ sequence, type: 'usage', data })),
      modelCalls: calls,
    }) as unknown as RunRecord;
  const cut = { answered: false, usage: used };
  const answered = { answered: true, usage: used };

  const two = [answered, answered];
  const total = { ...used, inputTokens: 200, outputTokens: 14 };

  const three = [answered, answered, answered];
  const twice = { ...used, inputTokens: 200, outputTokens: 14 };

  it.each([
    ['one total per run over several turns', record([used, twice], three)],
    ['one total at the end for two responses', record([total], two)],
    ['one report a response', record([used])],
    ['cached input counted in', record([{ ...used, inputTokens: 100 }])],
    ['a lower bound of a response that was cut off', record([{ ...used, outputTokens: 1 }], [cut])],
    ['nothing for a response that was cut off', record([], [cut])],
  ])('passes: %s', (_name, given) => {
    expect(expectUsageOnce(given).passed).toBe(true);
  });

  it.each([
    ['a total that skips a response', record([twice], three)],
    ['one report a response and a total as well', record([used, used, total], two)],
    ['a total that is not the sum', record([{ ...total, inputTokens: 201 }], two)],
    ['reported twice', record([used, used])],
    ['not reported', record([])],
    ['other numbers', record([{ ...used, outputTokens: 8 }])],
    ['one report for two responses', record([used], two)],
    ['more than a cut response used', record([{ ...used, inputTokens: 101 }], [cut])],
    ['a cut response reported twice', record([used, used], [cut])],
  ])('fails: %s', (_name, given) => {
    expect(expectUsageOnce(given).passed).toBe(false);
  });
});
