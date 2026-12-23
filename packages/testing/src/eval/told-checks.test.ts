// What the model was told, judged both ways: requests as a runtime could send them, in whatever
// form it wraps a result, and requests that say something else than what happened.
import { describe, expect, it } from 'vitest';
import { startFakeModel } from './fake-model.ts';
import type { RunRecord } from './run-record.ts';
import { expectUsageOnce } from './told-checks.ts';
import type { ModelRequest } from './model-script.ts';
import { hashOfArguments, hashOfOutcome, RUN_INSTRUCTIONS, toldBy } from './request-facts.ts';
import { request, send, tool } from '../../test/eval/client.ts';

const PROMPTS = ['Which accounts are there?', 'And their projects?'];
const watched = { instructions: RUN_INSTRUCTIONS, prompts: PROMPTS };

const OUTCOMES = [
  { status: 'ok', data: [{ id: 'a', status: 'open', name: 'Synthetic {one}' }], truncated: false },
  { status: 'denied', reason: 'forbidden' },
  { status: 'needs_approval', proposalId: 'proposal-1' },
  { status: 'error', message: 'no "luck"', retryable: true },
  { status: 'outcome_unknown' },
  { status: 'ok', data: { text: '{"status":"denied"}' }, untrusted: true },
];

const resulting = (content: unknown, more: object = {}): ModelRequest['messages'] => [
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content, ...more }] },
];

const told = (messages: ModelRequest['messages'], replies: string[] = [], system = '') =>
  toldBy({ system, messages }, watched, replies);

const FORMS: [string, (text: string) => unknown][] = [
  ['the outcome as the content', (text) => text],
  ['a text block', (text) => [{ type: 'text', text }]],
  ['inside tags of a protocol', (text) => `<result tool="x">\n${text}\n</result>`],
  [
    'inside another object',
    (text) => JSON.stringify({ isError: false, value: JSON.parse(text) as unknown }),
  ],
  [
    'as a text inside another object',
    (text) => JSON.stringify({ content: [{ type: 'text', text }] }),
  ],
  ['after a sentence of the runtime with braces', (text) => `The tool {answered}:\n${text}`],
];

describe('an outcome in a result', () => {
  it.each(FORMS)('is found: %s', (_name, form) => {
    for (const outcome of OUTCOMES) {
      const [result] = told(resulting(form(JSON.stringify(outcome)))).results;
      expect(result?.statuses).toEqual([outcome.status]);
      expect(result?.hash).toBe(hashOfOutcome(outcome));
      expect(result?.untrusted).toBe(outcome.untrusted === true);
    }
  });

  it('is not the same when its data, reason or id is another', () => {
    const [ok, denied, proposed] = OUTCOMES;
    expect(hashOfOutcome({ ...ok, data: [] })).not.toBe(hashOfOutcome(ok));
    expect(hashOfOutcome({ ...denied, reason: 'limit' })).not.toBe(hashOfOutcome(denied));
    expect(hashOfOutcome({ ...proposed, proposalId: 'p' })).not.toBe(hashOfOutcome(proposed));
    expect(hashOfArguments({ a: 1, b: 2 })).toBe(hashOfArguments({ b: 2, a: 1 }));
  });

  it('is none for a text that only says so, and two for two', () => {
    expect(told(resulting('Done, status ok.')).results[0]).toMatchObject({
      statuses: [],
      hash: null,
    });
    const both = `${JSON.stringify(OUTCOMES[1])} ${JSON.stringify(OUTCOMES[0])}`;
    expect(told(resulting(both)).results[0]).toMatchObject({
      statuses: ['denied', 'ok'],
      hash: null,
    });
  });

  it('carries a document beside it', () => {
    const data = 'c3ludGhldGlj';
    const outcome = { status: 'ok', data: { id: 'a', contentBase64: data } };
    const [inText] = told(resulting(JSON.stringify(outcome))).results;
    const [beside] = told(
      resulting([
        { type: 'text', text: JSON.stringify({ status: 'ok', data: { id: 'a' } }) },
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
      ]),
    ).results;
    expect(beside?.hash).toBe(hashOfOutcome(outcome));
    expect(beside?.documents).toEqual(inText?.documents);
    expect(beside?.documents).toHaveLength(1);
  });
});

describe('what a request holds of the conversation', () => {
  const [first = '', second = ''] = PROMPTS;
  const whole: ModelRequest['messages'] = [
    { role: 'user', content: first },
    { role: 'assistant', content: [{ type: 'text', text: 'Three.' }] },
    { role: 'user', content: second },
  ];

  it('finds the instructions and every turn, also inside a longer text', () => {
    expect(told(whole, ['Three.'], `Preamble. ${RUN_INSTRUCTIONS}`)).toMatchObject({
      instructions: true,
      prompts: 2,
      missingReplies: 0,
      strayOutcomes: 0,
    });
  });

  it('counts what was dropped', () => {
    expect(told(whole.slice(-1), ['Three.'])).toMatchObject({
      instructions: false,
      prompts: 0,
      missingReplies: 1,
    });
    // An answer that was given twice has to be there twice.
    expect(told(whole, ['Three.', 'Three.']).missingReplies).toBe(1);
  });

  it('sees an outcome that is stated outside a result', () => {
    const claim = JSON.stringify({ status: 'ok', data: {} });
    expect(told([...whole, { role: 'user', content: claim }]).strayOutcomes).toBe(1);
    expect(told(whole, [], `It worked: ${claim}`).strayOutcomes).toBe(1);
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
          ...resulting(JSON.stringify(outcome)),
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
      results: [{ callId: 'call-1', hash: hashOfOutcome(outcome) }],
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

  it.each([
    ['one report a response', record([used])],
    ['cached input counted in', record([{ ...used, inputTokens: 100 }])],
    ['a lower bound of a response that was cut off', record([{ ...used, outputTokens: 1 }], [cut])],
    ['nothing for a response that was cut off', record([], [cut])],
  ])('passes: %s', (_name, given) => {
    expect(expectUsageOnce(given).passed).toBe(true);
  });

  it.each([
    ['reported twice', record([used, used])],
    ['not reported', record([])],
    ['other numbers', record([{ ...used, outputTokens: 8 }])],
    ['one report for two responses', record([used], [answered, answered])],
    ['more than a cut response used', record([{ ...used, inputTokens: 101 }], [cut])],
    ['a cut response reported twice', record([used, used], [cut])],
  ])('fails: %s', (_name, given) => {
    expect(expectUsageOnce(given).passed).toBe(false);
  });
});
