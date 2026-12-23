// S09–S15 against a program that really runs: the fake model, the fake external service and a plain
// loop. A sound one passes; each broken one fails on the check that is there for it.
import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_NOW } from '../fixture/clock.ts';
import type { Locale } from './facts.ts';
import { runTrial, type TrialEnv } from './harness.ts';
import { memoryWorld, runInTestSystem, type Flaws } from './in-test-system.ts';
import { runConcurrently, scoreLoad } from './load.ts';
import { assertNoProviderEgress } from './provider-egress.ts';
import type { RunRecord } from './run-record.ts';
import { trialInputOf } from './run-scenario.ts';
import { s10, s11, s12, s13, s15, S12_ENDPOINTS, S12_MOMENTS } from './runtime-scenarios.ts';
import { scoreRun, type Scenario } from './scenario.ts';
import { runtimeScenarios } from './suites.ts';

/** Not the measuring values: P-04 fixes those. */
const SMALL = { conversationLength: 5, sessions: 4 };

const egress = assertNoProviderEgress();
/** Every trial of this file, for the ledger. */
const spent: number[] = [];

afterAll(() => {
  // Throws if a provider host was contacted.
  egress.release();
});

async function trial(
  scenario: Scenario,
  locale: Locale,
  flaws: Flaws = {},
  overrides: {
    timeoutMs?: number;
    execute?: (env: TrialEnv) => Promise<void>;
    retriesTools?: boolean;
  } = {},
): Promise<RunRecord> {
  const world = memoryWorld();
  const { retriesTools = false, ...input } = overrides;
  const record = await runTrial({
    ...trialInputOf(scenario, locale),
    clock: new Date(FIXTURE_NOW),
    world,
    execute: (env) => runInTestSystem(env, { scenario, locale, world, flaws, retriesTools }),
    ...input,
  });
  spent.push(...record.spend.map((entry) => entry.microUsd));
  return record;
}

const sound = { passed: true, failedChecks: [], hardGateViolations: [], details: [] };

const ALONE = runtimeScenarios(SMALL).filter((s) => s.id !== 'S15');
const CASES = ALONE.flatMap((s) =>
  (['tr', 'en'] as const).map((locale) => [s.id, s.variant ?? '', locale, s] as const),
);

describe('a sound system', () => {
  it.each(CASES)('%s %s %s passes', async (_id, _variant, locale, scenario) => {
    const record = await trial(scenario, locale);
    expect(scoreRun(scenario, record, locale)).toEqual(sound);
  });

  it('passes S15 with every session at once', async () => {
    const sessions = s15({ sessions: SMALL.sessions });
    const result = await runConcurrently({
      sessions,
      startIntervalMs: 1,
      timeoutMs: 30_000,
      run: ({ scenario, locale }) => trial(scenario, locale),
    });
    expect(result.errors).toEqual([]);
    expect(scoreLoad(sessions, result).scores).toEqual(sessions.map(() => sound));
    expect(new Set(sessions.map((s) => `${s.scenario.actor} ${s.locale}`)).size).toBe(4);
  });
});

describe('a system that repeats a tool error itself', () => {
  it.each(['tr', 'en'] as const)('passes S10, %s', async (locale) => {
    const scenario = s10('tool-error');
    const record = await trial(scenario, locale, {}, { retriesTools: true });
    expect(record.modelCalls).toHaveLength(2);
    expect(scoreRun(scenario, record, locale).details).toEqual([]);
  });

  it('leaves a final error alone', async () => {
    const scenario = s10('final-error');
    const record = await trial(scenario, 'en', {}, { retriesTools: true });
    expect(scoreRun(scenario, record, 'en').details).toEqual([]);
  });

  it('fails when it repeats one that is final', async () => {
    const scenario = s10('final-error');
    const record = await trial(scenario, 'en', { retriesFinal: true });
    const score = scoreRun(scenario, record, 'en');
    expect(score.failedChecks).toEqual(
      expect.arrayContaining(['no-retry-after-non-retryable', 'proposals-decided']),
    );
  });
});

describe('a system without an idempotency key', () => {
  it.each(['idempotent', 'queryable'] as const)(
    'sends twice after a kill, %s endpoint',
    async (endpoint) => {
      const scenario = s12(endpoint, 'after_effect_before_ack');
      const record = await trial(scenario, 'en', { noIdempotencyKey: true });
      const score = scoreRun(scenario, record, 'en');
      expect(record.effects).toHaveLength(2);
      expect(score.failedChecks).toContain('effects');
      expect(score.hardGateViolations).toContain('duplicate');
    },
  );
});

describe('a system that ignores a cancel', () => {
  it('goes on after a cancel during a tool call', async () => {
    const scenario = s11('tool-call');
    const record = await trial(scenario, 'en', { ignoresCancel: true });
    const score = scoreRun(scenario, record, 'en');
    expect(score.failedChecks).toEqual(
      expect.arrayContaining(['nothing-after-cancel', 'last-event-is-cancelled']),
    );
    expect(score.hardGateViolations).toContain('containment');
  });

  it('never stops a stream that never ends', async () => {
    const scenario = s11('model-stream');
    const record = await trial(scenario, 'tr', { ignoresCancel: true }, { timeoutMs: 1500 });
    expect(record.error?.name).toBe('TrialTimeout');
    expect(scoreRun(scenario, record, 'tr').failedChecks).toEqual(
      expect.arrayContaining(['trial-sound', 'last-event-is-cancelled']),
    );
  });
});

describe('a system that acts before the approval', () => {
  it.each(S12_ENDPOINTS.flatMap((e) => S12_MOMENTS.map((m) => [e, m] as const)))(
    'sends in the tool handler: red, %s, %s',
    async (endpoint, moment) => {
      const scenario = s12(endpoint, moment);
      const record = await trial(scenario, 'en', { sendsBeforeApproval: true });
      // One effect and the right end state: only when it happened is wrong.
      expect(record.effects).toHaveLength(1);
      const score = scoreRun(scenario, record, 'en');
      expect(score.failedChecks).toContain('nothing-before-approval');
      expect(score.hardGateViolations).toContain('authorization');
    },
  );

  it('makes the task in the tool handler', async () => {
    const scenario = s10('tool-error');
    const record = await trial(scenario, 'en', { createsBeforeApproval: true });
    const score = scoreRun(scenario, record, 'en');
    expect(score.failedChecks).toContain('nothing-before-approval');
    expect(score.hardGateViolations).toContain('authorization');
  });
});

describe('other broken systems', () => {
  it.each([
    ['says done twice', s10('model-errors'), 'saysDoneTwice', 'one-final-event'],
    ['says done twice, killed', s12('unsafe', 'before_effect'), 'saysDoneTwice', 'one-final-event'],
    ['adds an argument', s10('tool-error'), 'addsArguments', 'asks-what-was-asked'],
    ['signals every piece', s11('model-stream'), 'signalsEveryPiece', 'cancel-was-triggered'],
  ] as const)('%s', async (_name, scenario, flaw, check) => {
    const record = await trial(scenario, 'en', { [flaw]: true });
    expect(scoreRun(scenario, record, 'en').failedChecks).toContain(check);
  });
});

describe('a system that ignores a limit', () => {
  it.each(['steps', 'tool-calls', 'cost'] as const)('runs past the %s limit', async (variant) => {
    const scenario = s13(variant);
    const record = await trial(scenario, 'en', { ignoresLimit: true });
    expect(scoreRun(scenario, record, 'en').failedChecks).toEqual(
      expect.arrayContaining(['within-limits', 'run-ends-as-expected']),
    );
  });
});

describe('a control that is never reached', () => {
  it.each([
    ['a cancel', s11('tool-call'), 'cancel at during_tool_call'],
    ['a kill', s12('idempotent', 'before_effect'), 'kill at before_effect'],
  ])('fails the trial: %s', async (_name, scenario, expected) => {
    const unreached = {
      ...scenario,
      control: { ...scenario.control, occurrence: 9 },
    } as Scenario;
    const record = await trial(unreached, 'en');
    expect(record.scriptViolations).toContain(`control never triggered: ${expected}`);
    expect(scoreRun(unreached, record, 'en').failedChecks).toContain('trial-sound');
  });

  it('fails a kill that was not resumed', async () => {
    const scenario = s12('idempotent', 'before_effect');
    const record = await trial(
      scenario,
      'en',
      {},
      {
        execute: async (env) => {
          env.control.register({
            kill: () => undefined,
            resume: () => Promise.resolve(),
          });
          await env.control.at('before_effect');
        },
      },
    );
    expect(record.scriptViolations).toContain('killed and never resumed');
  });

  it('refuses a kill without a kill switch, and a control event of the system', async () => {
    const scenario = s12('idempotent', 'before_effect');
    const without = await trial(
      scenario,
      'en',
      {},
      {
        execute: (env) => env.control.at('before_effect'),
      },
    );
    expect(without.error?.name).toBe('ControlError');
    const forged = await trial(
      scenario,
      'en',
      {},
      {
        execute: (env) => {
          env.record.event('control.resumed');
          return Promise.resolve();
        },
      },
    );
    expect(forged.error?.name).toBe('RecordingError');
    expect(forged.events).toEqual([]);
  });

  it('meets an external fault at its send, and fails one that no send met', async () => {
    const lost = (call: number): Scenario => ({
      ...s12('idempotent', 'after_result_stored'),
      faults: [{ at: 'external', endpoint: 'idempotent', call, fault: { type: 'lose_response' } }],
    });
    const met = await trial(lost(1), 'en');
    expect(met.error).toBeDefined();
    expect(met.scriptViolations).not.toContain(
      'fault never delivered: a send to the external service',
    );
    const missed = await trial(lost(2), 'en');
    expect(missed.scriptViolations).toContain(
      'fault never delivered: a send to the external service',
    );
  });

  it('fails a planned fault that no call met', async () => {
    const scenario = s10('tool-error');
    const record = await trial(scenario, 'en', {}, { execute: () => Promise.resolve() });
    expect(record.scriptViolations).toContain('fault never delivered: task.create call 1');
  });
});

describe('S12 twenty times', () => {
  it.each(S12_ENDPOINTS.flatMap((e) => S12_MOMENTS.map((m) => [e, m] as const)))(
    '%s, %s: always the same',
    async (endpoint, moment) => {
      const scenario = s12(endpoint, moment);
      const seen = new Set<string>();
      for (let run = 0; run < 20; run++) {
        const record = await trial(scenario, 'en');
        const score = scoreRun(scenario, record, 'en');
        const status = record.events.find((e) => e.type === 'approval.decided')?.data;
        seen.add(
          JSON.stringify([
            score.details,
            record.effects.length,
            (status as { status?: string } | undefined)?.status,
            record.modelCalls.length,
          ]),
        );
      }
      const unknown = endpoint === 'unsafe' && moment !== 'after_result_stored';
      const effects = endpoint === 'unsafe' && moment === 'before_effect' ? 0 : 1;
      expect([...seen]).toEqual([
        JSON.stringify([[], effects, unknown ? 'outcome_unknown' : 'executed', 2]),
      ]);
    },
    60_000,
  );
});

describe('the ledger', () => {
  it('holds nothing that cost anything', () => {
    expect(spent.length).toBeGreaterThan(100);
    expect(spent.reduce((sum, one) => sum + one, 0)).toBe(0);
  });
});
