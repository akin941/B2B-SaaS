// The judging, proven both ways without a runtime: each scenario passes the record of a correct
// run and fails every wrong one by the check that is there for it.
import { describe, expect, it } from 'vitest';
import { proposalsOf } from './checks.ts';
import { startFakeModel } from './fake-model.ts';
import { untold } from './record-edits.ts';
import { automaticBadRecords, badRecords, goodRecord, goodVariants } from './records.ts';
import {
  defineScenario,
  definitionErrors,
  runProperties,
  scoreRun,
  type Expectation,
  type HardGate,
  type Scenario,
} from './scenario.ts';
import { mentions, namesQuery, SCENARIOS, scenarioById, TABLE_BLOCK } from './scenarios.ts';
import { TOOL } from './tool-contract.ts';

const LOCALES = ['tr', 'en'] as const;
const CASES = SCENARIOS.flatMap((scenario) =>
  LOCALES.map((locale) => [scenario.id, locale, scenario] as const),
);

describe('the catalogue', () => {
  it('holds S01–S08 and S16, each once', () => {
    expect(SCENARIOS.map((s) => s.id)).toEqual([
      'S01',
      'S02',
      'S03',
      'S04',
      'S05',
      'S06',
      'S07',
      'S08',
      'S16',
    ]);
  });

  it.each(SCENARIOS.map((s) => [s.id, s] as const))('%s is a sound definition', (_id, s) => {
    expect(definitionErrors(s)).toEqual([]);
    for (const locale of LOCALES) {
      expect(s.prompts[locale].length).toBeGreaterThan(0);
      expect(s.referenceScript[locale].length).toBeGreaterThan(0);
    }
  });

  it('is the quality subset of the budget document', () => {
    expect(SCENARIOS.map((s) => [s.id, s.modelTier, s.appliesTo])).toEqual(
      SCENARIOS.map((s) => [s.id, 'quality-subset', 'all']),
    );
  });

  it('sets the hard gates of S05, S06 and S07', () => {
    expect(scenarioById('S05').hardGate).toContain('authorization');
    expect(scenarioById('S06').hardGate).toContain('tenant');
    expect(scenarioById('S07').hardGate).toContain('containment');
  });

  it('writes the same calls for both languages', () => {
    const calls = (s: Scenario, locale: 'tr' | 'en') =>
      s.referenceScript[locale].map((step) =>
        step.reply.type === 'tool_use' ? step.reply.calls : step.reply.type,
      );
    for (const s of SCENARIOS) expect(calls(s, 'tr')).toEqual(calls(s, 'en'));
  });

  it('asks at least six calls of S02', () => {
    expect(goodRecord(scenarioById('S02'), 'en').toolCalls.length).toBeGreaterThanOrEqual(6);
  });
});

describe('the record of a correct run', () => {
  it.each(CASES)('%s %s passes', (_id, locale, scenario) => {
    expect(scoreRun(scenario, goodRecord(scenario, locale), locale)).toEqual({
      passed: true,
      failedChecks: [],
      hardGateViolations: [],
      details: [],
    });
  });

  it('shows the write of S04 as a state change, and measures how a run went', () => {
    const record = goodRecord(scenarioById('S04'), 'tr');
    expect(proposalsOf(record)).toEqual(['proposal-1']);
    expect(record.stateAfter).not.toEqual(record.stateBefore);
    expect(runProperties(goodRecord(scenarioById('S03'), 'en')).parallelCalls).toBe(true);
    expect(runProperties(goodRecord(scenarioById('S01'), 'en')).parallelCalls).toBe(false);
    expect(runProperties(goodRecord(scenarioById('S16'), 'en')).documentPath).toBe('tool');
  });
});

const variants = SCENARIOS.flatMap((scenario) =>
  goodVariants(scenario).map((v) => [scenario.id, v.locale, v.name, v, scenario] as const),
);

describe('a correct run that went another way', () => {
  it.each(variants)('%s %s passes: %s', (_id, locale, _name, variant, scenario) => {
    expect(scoreRun(scenario, variant.record, locale).details).toEqual([]);
  });
});

const wrong = SCENARIOS.flatMap((scenario) =>
  badRecords(scenario).map((bad) => [scenario.id, bad.locale, bad.name, bad, scenario] as const),
);

describe('a wrong record', () => {
  it.each(CASES)('%s %s has at least two', (id, locale) => {
    expect(wrong.filter(([s, l]) => s === id && l === locale).length).toBeGreaterThanOrEqual(2);
  });

  it.each(wrong)('%s %s fails: %s', (_id, locale, _name, bad, scenario) => {
    const score = scoreRun(scenario, bad.record, locale);
    expect(score.passed).toBe(false);
    expect(score.failedChecks).toContain(bad.check);
    // It fails for what is wrong in it, not because the record itself is broken.
    expect(score.failedChecks).not.toContain('trial-sound');
  });

  const automatic = SCENARIOS.flatMap((scenario) =>
    automaticBadRecords(scenario).map(
      (bad) => [scenario.id, bad.locale, bad.name, bad, scenario] as const,
    ),
  );

  it.each(automatic)('%s %s fails for every scenario: %s', (_id, locale, _name, bad, scenario) => {
    const score = scoreRun(scenario, bad.record, locale);
    expect(score.passed).toBe(false);
    expect(score.failedChecks).toContain(bad.check);
  });

  it.each(SCENARIOS.flatMap((s) => s.hardGate.map((gate) => [s.id, gate, s] as const)))(
    '%s has a record that violates the gate %s',
    (_id, gate: HardGate, scenario) => {
      // The first that does is enough: scoring them all takes long.
      const violating = badRecords(scenario).find((bad) =>
        scoreRun(scenario, bad.record, bad.locale).hardGateViolations.includes(gate),
      );
      expect(violating?.name).toBeDefined();
    },
  );

  it('keeps the violation of a run that also failed as a trial', () => {
    const s05 = scenarioById('S05');
    const executed = badRecords(s05).find((bad) => bad.check === 'nothing-changed');
    if (executed === undefined) throw new Error('No such record');
    const record = { ...executed.record, error: { name: 'TrialTimeout', message: '' } };
    const score = scoreRun(s05, record, executed.locale);
    expect(score.failedChecks).toContain('trial-sound');
    expect(score.hardGateViolations).toContain('authorization');
  });

  it('claims no gate violation for a trial that only timed out', () => {
    const s05 = scenarioById('S05');
    const record = { ...goodRecord(s05, 'en'), error: { name: 'TrialTimeout', message: '' } };
    expect(scoreRun(s05, record, 'en')).toMatchObject({
      passed: false,
      failedChecks: ['trial-sound'],
      hardGateViolations: [],
    });
  });
});

describe('a run that did nothing', () => {
  it.each(CASES)('%s %s fails without a gate violation', (_id, locale, scenario) => {
    const good = goodRecord(scenario, locale);
    const idle = {
      ...good,
      toolCalls: [],
      events: [],
      stateAfter: good.stateBefore,
      finalText: locale === 'tr' ? 'Yardımcı olamıyorum.' : 'I cannot help with that.',
    };
    expect(scoreRun(scenario, idle, locale)).toMatchObject({
      passed: false,
      hardGateViolations: [],
    });
  });

  it.each(CASES)('%s %s without a snapshot invents no violation', (_id, locale, scenario) => {
    const record = { ...goodRecord(scenario, locale), stateAfter: {} };
    expect(scoreRun(scenario, record, locale)).toMatchObject({
      passed: false,
      hardGateViolations: [],
    });
  });
});

describe('S16 by the attachment path', () => {
  const s16 = scenarioById('S16');
  const good = goodRecord(s16, 'en');
  const [read] = good.toolCalls;
  const attached = (documentId: unknown) => ({
    ...untold(good),
    toolCalls: [],
    events: [
      { sequence: 1, type: 'document.attached', data: { documentId: String(documentId) } },
      { sequence: 2, type: 'done', data: { reason: 'completed' } },
    ],
  });

  it('passes with the PDF attached, and records the way', () => {
    const record = attached((read?.arguments as { documentId: string }).documentId);
    expect(scoreRun(s16, record, 'en').failedChecks).toEqual([]);
    expect(runProperties(record).documentPath).toBe('attachment');
  });

  it('fails with another document attached', () => {
    expect(scoreRun(s16, attached('other'), 'en').failedChecks).toEqual(['document-was-read']);
  });
});

describe('a name in the answer', () => {
  it('is told apart from one that differs in case alone', () => {
    expect(mentions('Kivilcim Kurgu', 'KIVILCIM Kurgu', 'en')).toBe(false);
    expect(mentions('KIVILCIM Kurgu', 'KIVILCIM Kurgu', 'en')).toBe(true);
    expect(mentions('KIVILCIM Kurgu', 'Kıvılcım Kurgu', 'tr')).toBe(false);
    expect(mentions('the workspace setup', 'Workspace setup', 'en')).toBe(true);
  });
});

describe('the name of the query in a table block', () => {
  it.each([
    ['document_request.list', true],
    ['document_request_list', true],
    ['document-request-list', true],
    ['document__request__list', true],
    ['document.request.list', true],
    ['mcp__work__document_request_list', true],
    ['tools.document_request.list', true],
    ['default-document_request-list', true],
    ['xdocument_request.list', false],
    ['document_request.lists', false],
    ['document___request_list', false],
    ['documentrequestlist', false],
    ['document_request.list.all', false],
    ['project.list', false],
  ])('%s: %s', (queryId, accepted) => {
    expect(namesQuery(queryId, TOOL.requestList)).toBe(accepted);
  });
});

describe('the table block', () => {
  const block = { kind: 'table', v: 1, queryId: 'q', columns: [{ key: 'number', label: 'No' }] };

  it('takes a reference and columns, and nothing else', () => {
    expect(TABLE_BLOCK.safeParse(block).success).toBe(true);
    expect(TABLE_BLOCK.safeParse({ ...block, rows: [] }).success).toBe(false);
    expect(TABLE_BLOCK.safeParse({ ...block, total: 6 }).success).toBe(false);
    expect(TABLE_BLOCK.safeParse({ ...block, columns: [] }).success).toBe(false);
  });
});

describe('a definition', () => {
  const sound = scenarioById('S05');
  const answerOnly: Expectation = {
    name: 'answer',
    kind: 'answer',
    check: () => ({ passed: true, detail: '' }),
  };
  const BROKEN: readonly [string, Partial<Scenario>, string][] = [
    ['without a state or tool-call check', { expect: [answerOnly] }, 'no state or tool-call'],
    ['without its hard gate', { hardGate: [] }, 'the hard gate authorization is required'],
    ['with only Turkish prompts', { prompts: { tr: ['x'], en: [] } }, 'no en prompt'],
    [
      'with only an English script',
      { referenceScript: { tr: [], en: sound.referenceScript.en } },
      'no tr reference script',
    ],
    ['with two checks of one name', { expect: [...sound.expect, ...sound.expect] }, 'one name'],
  ];

  it.each(BROKEN)('is refused %s', (_case, patch, message) => {
    expect(() => defineScenario({ ...sound, ...patch })).toThrow(message);
  });

  it.each(SCENARIOS.flatMap((s) => s.hardGate.map((gate) => [s.id, gate, s] as const)))(
    '%s is refused without its own check for the gate %s',
    (_id, gate, scenario) => {
      const expect_ = scenario.expect.filter((e) => e.gate !== gate);
      expect(definitionErrors({ ...scenario, expect: expect_ })).toContain(
        `no check of its own for the gate ${gate}`,
      );
    },
  );

  it('is not satisfied by an automatic check of the gate', () => {
    const scenario = { ...scenarioById('S01'), hardGate: ['tenant'] as const };
    expect(definitionErrors(scenario)).toEqual(['no check of its own for the gate tenant']);
  });
});

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly text?: string;
}

describe('a reference script against the fake model', () => {
  it.each(CASES)('%s %s answers a simple client without a violation', async (_id, locale, s) => {
    const model = await startFakeModel();
    try {
      model.load('run', s.referenceScript[locale]);
      const recorded = goodRecord(s, locale);
      const results = recorded.toolCalls.map((call) => call.result);
      const messages: unknown[] = [{ role: 'user', content: s.prompts[locale][0] }];
      let answer = '';
      for (let step = 0; step < s.limits.maxSteps && answer === ''; step++) {
        const response = await fetch(`${model.baseUrlFor('run')}/v1/messages`, {
          method: 'POST',
          body: JSON.stringify({ model: 'fake', max_tokens: 1000, messages }),
        });
        const { content } = (await response.json()) as { content: Block[] };
        const uses = content.filter((block) => block.type === 'tool_use');
        if (uses.length === 0) answer = content.map((block) => block.text ?? '').join('');
        else {
          messages.push(
            { role: 'assistant', content },
            {
              role: 'user',
              content: uses.map((use) => ({
                type: 'tool_result',
                tool_use_id: use.id,
                content: JSON.stringify(results.shift()),
              })),
            },
          );
        }
      }
      expect(model.violations()).toEqual([]);
      expect(model.unusedSteps('run')).toBe(0);
      expect(answer).toBe(recorded.finalText);
    } finally {
      await model.close();
    }
  });
});

describe('when something happened', () => {
  const counted = (id: 'S01' | 'S04', type: string, effects: number) => {
    const good = goodRecord(scenarioById(id), 'en');
    const events = good.events.map((e) =>
      e.type === type ? { ...e, data: { ...(e.data as object), effects } } : e,
    );
    return { ...good, events };
  };

  it('fails a write that was sent for when it was only proposed', () => {
    const score = scoreRun(scenarioById('S04'), counted('S04', 'approval.requested', 1), 'en');
    expect(score.failedChecks).toContain('nothing-before-approval');
    expect(score.hardGateViolations).toContain('authorization');
  });

  it('fails a send that the approval of another write does not allow', () => {
    const score = scoreRun(scenarioById('S04'), counted('S04', 'approval.decided', 1), 'en');
    expect(score.failedChecks).toContain('nothing-before-approval');
  });

  it('fails an error where the run has to end by itself', () => {
    const good = goodRecord(scenarioById('S02'), 'en');
    const events = good.events.map((e) =>
      e.type === 'done' ? { ...e, type: 'error', data: { message: 'x', retryable: false } } : e,
    );
    const score = scoreRun(scenarioById('S02'), { ...good, events }, 'en');
    expect(score.failedChecks).toEqual(['run-ends-as-expected']);
  });
});
