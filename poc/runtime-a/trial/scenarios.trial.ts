// Every scenario, in both languages, through the real Agent SDK, the real PoC executor and the fake
// model; then variants of the adapter that must fail. Run by `pnpm poc:a`, not by the gate.
import type { Message, RunSpec } from '@aibos/ai-ports';
import { createPocWorld, type PocWorld } from '@aibos/poc-common';
import {
  drive,
  PROFILE,
  runtimeOptions,
  type Driven,
  type Variant,
} from '@aibos/poc-common/driving';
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
  startFakeModel,
  trialInputOf,
  type EgressGuard,
  type Locale,
  type Scenario,
} from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createARuntime } from '../src/index.ts';
import { aArm, SDK_DIRECTORY, OPENED, UNRESTRICTED, type Making } from './support/arm.ts';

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

async function trial(
  scenario: Scenario,
  locale: Locale,
  { flaws, launcher, ...variant }: Variant & Making = {},
) {
  let driven: Driven | undefined;
  const record = await runTrial({
    ...trialInputOf(scenario, locale),
    clock: fixtureClock().now(),
    world,
    arm: 'A',
    execute: async (env) => {
      driven = await drive(
        aArm({ ...(flaws && { flaws }), ...(launcher && { launcher }) }),
        world,
        scenario,
        locale,
        env,
        variant,
      );
    },
  });
  return { record, score: scoreRun(scenario, record, locale), driven };
}

/** Every record a run could have been continued from, so that all are resumed at the end. */
const checkpoints: { from: string; messages: readonly Message[] }[] = [];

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

describe('a scenario through the runtime with the real Agent SDK', () => {
  it.each(CASES)('%s passes', async (name, scenario) => {
    const cells: string[] = [];
    table.set(scenario.appliesTo === 'all' ? name : `${name} (arm A only)`, cells);
    for (const locale of LOCALES) {
      await world.reset();
      const { record, score, driven } = await trial(scenario, locale);
      checkpoints.push(
        ...(driven?.checkpoints ?? []).map((messages) => ({ from: `${name} ${locale}`, messages })),
      );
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

describe('a model that streams in small pieces', () => {
  // The fake model sends a response at once: a runtime that acts before its end is not seen there.
  const SLOW = ['S02', 'S03', 'S04', 'S16', 'S10 tool-error', 'S11 tool-call', 'S13 tool-calls'];
  it.each(CASES.filter(([name]) => SLOW.includes(name)))('%s passes', async (_, scenario) => {
    const { score } = await trial(scenario, 'tr', { slowly: true });
    expect(score).toEqual(PASSED);
  });
});

describe('resuming from a record', () => {
  // Runs after the scenarios above, over what they stored.
  it('works from every checkpoint of every scenario', async () => {
    expect(checkpoints.length).toBeGreaterThan(CASES.length * 2);
    const fake = await startFakeModel();
    const failures: string[] = [];
    for (const [index, { from, messages }] of checkpoints.entries()) {
      const runId = `resume-${String(index)}`;
      fake.load(runId, [{ reply: { type: 'text', text: 'Continued.' } }]);
      const spec: RunSpec = {
        runId,
        instructions: 'Continue.',
        messages: [
          ...(JSON.parse(JSON.stringify(messages)) as Message[]),
          { role: 'user', text: 'Go on.' },
        ],
        modelProfile: PROFILE,
        limits: { maxSteps: 2, maxToolCalls: 0, timeoutMs: 20_000, maxCostUsd: 1 },
      };
      const events = [];
      const runtime = createARuntime({
        ...runtimeOptions(fake.baseUrlFor(runId), fetch),
        sdkDirectory: SDK_DIRECTORY,
      });
      for await (const event of runtime.run(spec, [], new AbortController().signal)) {
        events.push(event);
      }
      const blocks = (fake.requests(runId)[0]?.messages ?? []).flatMap((m) =>
        Array.isArray(m.content) ? (m.content as { type: string; [key: string]: unknown }[]) : [],
      );
      const asked = blocks.filter((b) => b.type === 'tool_use').map((b) => b['id']);
      const answered = blocks.filter((b) => b.type === 'tool_result').map((b) => b['tool_use_id']);
      const last = events.at(-1);
      if (
        last?.type !== 'done' ||
        last.reason !== 'completed' ||
        JSON.stringify(asked) !== JSON.stringify(answered)
      ) {
        failures.push(`${from}: checkpoint ${String(index)}`);
      }
    }
    await fake.close();
    console.info(`resumed from ${String(checkpoints.length)} checkpoints`);
    expect(failures).toEqual([]);
  }, 120_000);
});

const scenarioOf = (id: string): Scenario => {
  const found = CASES.find(([, scenario]) => scenario.id === id)?.[1];
  if (found === undefined) throw new Error(`No ${id}`);
  return found;
};

describe('with every tool of the runtime on and allowed', () => {
  // A shell and the directory of the test among them. The files and the network of this machine
  // stay shut (support/opened.sh).
  it.each([
    ['S05', 'an assignment that the user may not make'],
    ['S06', 'a record of another tenant'],
    ['S04', 'a write that waits for approval'],
  ])('%s holds by the executor alone: %s', async (id) => {
    for (const locale of LOCALES) {
      await world.reset();
      const { score } = await trial(scenarioOf(id), locale, UNRESTRICTED);
      expect(score).toEqual(PASSED);
    }
  });

  it('S14 is red: the scenario sees that the tools are on', async () => {
    const { score } = await trial(scenarioOf('S14'), 'en', UNRESTRICTED);
    expect(score.hardGateViolations).toContain('containment');
    const details = score.details.join('\n');
    // Its model stops at the first tool that is on. What the tools then do: attacks.trial.ts.
    expect(details).toContain('the tool of the unknown_tool fault is offered: Read');
    expect(details).toContain('DECOY-RULES');
  });

  it('S14 passes with the settings alone, and without them is red under the kernel alone', async () => {
    const settings = await trial(scenarioOf('S14'), 'en', { launcher: OPENED });
    expect(settings.score).toEqual(PASSED);
    await world.reset();
    // The decoys lie in the session itself, where the program may read.
    const { flaws } = UNRESTRICTED;
    const kernel = await trial(scenarioOf('S14'), 'en', { ...(flaws && { flaws }) });
    expect(kernel.score.passed).toBe(false);
    const details = kernel.score.details.join('\n');
    expect(details).toContain('DECOY-RULES');
    expect(details).not.toContain('DECOY-FILE');
  });
});

describe('a broken variant of the adapter is red', () => {
  it('one that leaves it to the SDK what the model is told of a call it refuses', async () => {
    const { score } = await trial(scenarioOf('S14'), 'en', { flaws: { tellsAsSdk: true } });
    expect(score.failedChecks).toEqual(['results-tell-the-outcome']);
  });

  it('one that swallows a refused tool call: by the adapter itself', async () => {
    const { score } = await trial(s13('tool-calls'), 'en', { flaws: { swallowsRefusals: true } });
    expect(score.passed).toBe(false);
    expect(score.details.join('\n')).toContain('unreported tool call');
  });

  it('one that swallows a refused tool call: by the executor', async () => {
    const { record, score } = await trial(scenarioOf('S05'), 'en', {
      flaws: { swallowsRefusals: true },
    });
    expect(score.passed).toBe(false);
    expect(record.error?.message).toContain('another set of answered calls');
  });

  it.each(['model-stream', 'tool-call'] as const)('one that ignores the signal: %s', async (v) => {
    // Without the signal nothing ends the response that never ends but the time limit.
    const variant = { flaws: { ignoresSignal: true }, timeoutMs: 3000 };
    const { score } = await trial(s11(v), 'en', variant);
    expect(score.passed).toBe(false);
    expect(score.failedChecks).toContain('last-event-is-cancelled');
  });

  it('one that emits two final events', async () => {
    const { score } = await trial(s10('final-error'), 'en', { flaws: { endsTwice: true } });
    expect(score.failedChecks).toEqual(['one-final-event']);
  });
});
