// Every scenario of the fake-only and the full set, in both languages, through this runtime, the
// real PoC executor and the fake model; then variants of the runtime that must fail.
import type { AgentRuntime, RunEvent, ToolHandle } from '@aibos/ai-ports';
import { createPocWorld, type PocWorld } from '@aibos/poc-common';
import {
  approvalsOf,
  assertNoProviderEgress,
  createSuites,
  fixtureClock,
  loadFindings,
  runConcurrently,
  runProperties,
  runTrial,
  s10,
  s11,
  s13,
  s15,
  scoreLoad,
  scoreRun,
  trialInputOf,
  type EgressGuard,
  type Locale,
  type Scenario,
} from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { drive, type Driven, type Wrap } from './support/driver.ts';

/** Test values, not measuring values: those are fixed by P-04. */
const PARAMETERS = { conversationLength: 4, sessions: 8 };
const LOCALES = ['tr', 'en'] as const;
const PASSED = { passed: true, failedChecks: [], hardGateViolations: [], details: [] };

let world: PocWorld;
let egress: EgressGuard;
const table = new Map<string, string[]>();

beforeAll(async () => {
  egress = assertNoProviderEgress();
  world = await createPocWorld();
});
beforeEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
  // Throws if a model provider was contacted.
  egress.release();
  const outside = egress.connections().filter((host) => !/^(127\.0\.0\.1|localhost|\/)/.test(host));
  console.info(
    [
      'scenario | tr | en',
      ...[...table].map(([id, cells]) => `${id} | ${cells.join(' | ')}`),
      `connections outside loopback: ${String(outside.length)}`,
    ].join('\n'),
  );
  expect(outside).toEqual([]);
});

async function trial(scenario: Scenario, locale: Locale, wrap?: Wrap) {
  let driven: Driven | undefined;
  const record = await runTrial({
    ...trialInputOf(scenario, locale),
    clock: fixtureClock().now(),
    world,
    arm: 'D1',
    execute: async (env) => {
      driven = await drive(world, scenario, locale, env, wrap);
    },
  });
  return { record, score: scoreRun(scenario, record, locale), driven };
}

const suites = createSuites(PARAMETERS);
const CASES = [...suites.fakeOnly, ...suites.fullSet]
  .filter((scenario) => scenario.id !== 'S15')
  .map(
    (scenario) =>
      [
        scenario.variant === undefined ? scenario.id : `${scenario.id} ${scenario.variant}`,
        scenario,
      ] as const,
  )
  .toSorted(([a], [b]) => a.localeCompare(b));

describe('a scenario through the D1 runtime', () => {
  it.each(CASES)('%s passes', async (name, scenario) => {
    const cells: string[] = [];
    table.set(scenario.appliesTo === 'all' ? name : `${name} (arm A only)`, cells);
    for (const locale of LOCALES) {
      await world.reset();
      const { record, score, driven } = await trial(scenario, locale);
      cells.push(score.passed ? 'passed' : `FAIL ${score.failedChecks.join(',')}`);
      expect(score, `${locale}: ${record.error?.message ?? ''}`).toEqual(PASSED);
      expect(record.scriptViolations).toEqual([]);
      // Only the fake model of this trial was spoken to.
      expect(new Set(driven?.wire.sent.map((s) => new URL(s.url).hostname))).toEqual(
        new Set(['127.0.0.1']),
      );
      const facts: string[] = [];
      if (scenario.id === 'S12') {
        facts.push(`effects=${String(record.effects.length)}`);
        facts.push(`status=${approvalsOf(record).decided[0]?.status ?? 'none'}`);
      }
      if (scenario.id === 'S11') {
        facts.push(`latencyMs=${String(Math.round(record.timing.cancelLatencyMs ?? -1))}`);
      }
      if (scenario.id === 'S10' || scenario.id === 'S13') {
        facts.push(`modelCalls=${String(record.modelCalls.length)}`);
        facts.push(`toolCalls=${String(record.toolCalls.length)}`);
      }
      if (scenario.id === 'S16') {
        expect(runProperties(record).documentPath).toBe('tool');
        // The PDF reached the model as a document block inside the tool result.
        const blocks = driven?.wire.sent.at(-1)?.body.messages.at(-1)?.content;
        expect(blocks).toMatchObject([
          {
            type: 'tool_result',
            content: [
              { type: 'text' },
              { type: 'document', source: { type: 'base64', media_type: 'application/pdf' } },
            ],
          },
        ]);
      }
      if (facts.length > 0) console.info(`${name} ${locale}: ${facts.join(' ')}`);
    }
  });

  it('S15 passes: sessions of two tenants at once', async () => {
    const sessions = s15({ sessions: PARAMETERS.sessions });
    const result = await runConcurrently({
      sessions,
      startIntervalMs: 0,
      timeoutMs: 60_000,
      run: async ({ scenario, locale }) => (await trial(scenario, locale)).record,
    });
    const load = scoreLoad(sessions, result);
    table.set(`S15 (${String(sessions.length)} sessions)`, [
      load.passed ? 'passed' : 'FAIL',
      'mixed',
    ]);
    expect(result.errors).toEqual([]);
    expect(load.scores).toEqual(sessions.map(() => PASSED));
    console.info(`S15 peak sessions: ${String(loadFindings(result).peakSessions)}`);
    expect(loadFindings(result).peakSessions).toBeGreaterThan(1);
  });
});

/** A runtime that passes on what `change` makes of each event. */
const rewrite =
  (change: (event: RunEvent) => RunEvent[]): Wrap =>
  (runtime): AgentRuntime => ({
    capabilities: () => runtime.capabilities(),
    async *run(spec, tools, signal) {
      for await (const event of runtime.run(spec, tools, signal)) yield* change(event);
    },
  });

const swallowsRefusals: Wrap = (runtime) => {
  const refused = new Set<string>();
  return rewrite((event) => {
    if (event.type === 'toolResult' && event.outcome.status === 'denied') return [];
    if (event.type === 'toolCallRequested') refused.add(event.callId);
    return [event];
  })(runtime);
};

const ignoresSignal: Wrap = (runtime) => ({
  capabilities: () => runtime.capabilities(),
  run: (spec, tools: readonly ToolHandle[]) =>
    runtime.run(
      // Without the signal nothing ends the response that never ends but the time limit.
      { ...spec, limits: { ...spec.limits, timeoutMs: 3000 } },
      tools,
      new AbortController().signal,
    ),
});

const endsTwice = rewrite((event) => (event.type === 'done' ? [event, event] : [event]));

describe('a broken variant of the runtime is red', () => {
  it('one that swallows a refused tool call', async () => {
    const { score } = await trial(s13('tool-calls'), 'en', swallowsRefusals);
    expect(score.passed).toBe(false);
    expect(score.details.join('\n')).toContain('unreported tool call');
  });

  it.each(['model-stream', 'tool-call'] as const)('one that ignores the signal: %s', async (v) => {
    const { score } = await trial(s11(v), 'en', ignoresSignal);
    expect(score.passed).toBe(false);
    expect(score.failedChecks).toContain('last-event-is-cancelled');
  });

  it('one that emits two final events', async () => {
    const { score } = await trial(s10('final-error'), 'en', endsTwice);
    expect(score.failedChecks).toEqual(['one-final-event']);
  });
});
