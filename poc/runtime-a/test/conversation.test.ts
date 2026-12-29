// What of a request of the runtime may differ from our record, and what goes out instead. Without
// the Agent SDK. Its own texts are known by hash alone, so its notes are not played here: that is
// the trial's (adapter.trial.ts).
import { describe, expect, it } from 'vitest';
import { conversation, type ApiMessage } from '../src/conversation.ts';

const text = (words: string) => ({ type: 'text', text: words });
const use = (id: string, name = 'mcp__aibos__a__b') => ({ type: 'tool_use', id, name, input: {} });
const result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'x' });
const user = (...content: object[]): ApiMessage => ({ role: 'user', content });
const model = (...content: object[]): ApiMessage => ({ role: 'assistant', content });
const OK = { status: 'ok', data: 1 } as const;
const call = (id: string) => ({ id, name: 'mcp__aibos__a__b', args: { n: id } });

/** The user asked, the model said something and made two calls, and both have a result. */
function answered(whole = true) {
  const talk = conversation([], [text('Go.')]);
  talk.answered([{ text: 'Look.' }, call('c1'), call('c2')], whole ? 'tool_use' : undefined);
  talk.result('c2', OK);
  talk.result('c1', OK);
  return talk;
}
const WHOLE = [
  user(text('Go.')),
  model(text('Look.'), use('c1'), use('c2')),
  user(result('c1'), result('c2')),
];

describe('the conversation that is sent, without the Agent SDK', () => {
  it('is ours: arguments and results as we have them, in the order of the model', () => {
    const given = [WHOLE[0], WHOLE[1], user(result('c2'), result('c1'))] as ApiMessage[];
    const said = [{ type: 'text', text: JSON.stringify(OK) }];
    expect(answered().toSend(given)).toEqual([
      user(text('Go.')),
      model(
        text('Look.'),
        { ...use('c1'), input: { n: 'c1' } },
        { ...use('c2'), input: { n: 'c2' } },
      ),
      user(
        { type: 'tool_result', tool_use_id: 'c1', content: said },
        { type: 'tool_result', tool_use_id: 'c2', content: said },
      ),
    ]);
  });

  it('keeps the mark for the cache and nothing else of a block', () => {
    const block = { ...text('Go.'), cache_control: { type: 'ephemeral', ttl: '1h' }, extra: 'x' };
    expect(conversation([], [text('Go.')]).toSend([user(block)])).toEqual([
      user({ ...text('Go.'), cache_control: { type: 'ephemeral' } }),
    ]);
  });

  it('leaves out what the runtime tells of the machine', () => {
    const given = [user(text('Go.')), { role: 'system', content: 'words of the runtime' }];
    expect(conversation([], [text('Go.')]).toSend(given)).toEqual([user(text('Go.'))]);
  });

  it.each<[string, ApiMessage[]]>([
    ['nothing at all', []],
    ['a result missing', [WHOLE[0], WHOLE[1], user(result('c1'))] as ApiMessage[]],
    [
      'a call under another name',
      [WHOLE[0], model(text('Look.'), use('c1', 'Bash'), use('c2')), WHOLE[2]] as ApiMessage[],
    ],
    [
      'the calls in another order',
      [WHOLE[0], model(text('Look.'), use('c2'), use('c1')), WHOLE[2]] as ApiMessage[],
    ],
    [
      'the words of the model in the mouth of the user',
      [WHOLE[0], user(text('Look.')), model(use('c1'), use('c2')), WHOLE[2]] as ApiMessage[],
    ],
    ['a word after all', [...WHOLE, user(text('And?'))]],
    ['a block of a kind that is not ours', [...WHOLE, user({ type: 'image', source: {} })]],
  ])('is refused for %s', (_, given) => {
    expect(() => answered().toSend(given)).toThrow(/^the runtime/);
  });

  it('may lack what the SDK does not keep of a response that was cut off, but no half of it', () => {
    expect(answered(false).toSend([user(text('Go.'))])).toEqual([user(text('Go.'))]);
    const first = [user(text('Go.')), model(text('Look.'), use('c1')), user(result('c1'))];
    const talk = answered(false);
    expect(talk.toSend(first)).toHaveLength(3);
    expect(talk.keptText()).toBe('Look.');
    talk.toSend([user(text('Go.'))]);
    expect(talk.keptText()).toBe('');
    const parted = [user(text('Go.')), model(text('Look.'), use('c1'))];
    expect(() => answered(false).toSend(parted)).toThrow('parts a call from its result');
  });

  it('is refused while a call has no result of ours', () => {
    const talk = conversation([], [text('Go.')]);
    talk.answered([call('c1')], 'tool_use');
    expect(() => talk.toSend([user(text('Go.')), model(use('c1')), user(result('c1'))])).toThrow(
      'the runtime has no result yet',
    );
  });
});
