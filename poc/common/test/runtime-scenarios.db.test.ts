// S10–S13 against the PoC tool executor, with the small runtime of these tests. A kill is a hook of
// the executor that throws; the new process is a new executor with the same run id and nothing of
// the old one. No process is started here.
//
// Not run here, for what this runtime cannot do: S10 with model errors (it does not retry), S11
// during the model stream (it does not stream), S13 by tool calls and by cost (it counts neither).
// S09, S14 and S15 are judged from records in packages/testing only.
import type { RunSpec, ToolHandle } from '@aibos/ai-ports';
import {
  fixtureClock,
  approvalsOf,
  runTrial,
  s10,
  s11,
  s12,
  s13,
  S12_ENDPOINTS,
  S12_MOMENTS,
  scoreRun,
  startApprovalStep,
  trialInputOf,
  type ApprovalPort,
  type Locale,
  type Moment,
  type Scenario,
  type TrialEnv,
} from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext } from '../src/context.ts';
import type { CrashPoint } from '../src/tools/env.ts';
import { createToolExecutor, type ToolExecutor } from '../src/tools/executor.ts';
import { createBench, HOUR, type Bench } from './support/executor.ts';
import { testRuntime } from './support/runtime.ts';

let bench: Bench;
beforeAll(async () => {
  bench = await createBench();
});
beforeEach(async () => {
  await bench.reset();
});
afterAll(async () => {
  await bench.close();
});

const MOMENT_OF: Partial<Record<CrashPoint, Moment>> = {
  'external:sending': 'before_effect',
  'external:sent': 'after_effect_before_ack',
  'external:stored': 'after_result_stored',
};

/**
 * The faults and the moment of a tool call, around the handle of the executor. With `retries` the
 * host repeats a retryable error itself, and the model never sees it.
 */
const controlled = (handle: ToolHandle, env: TrialEnv, retries: boolean): ToolHandle => ({
  ...handle,
  async invoke(call, signal) {
    await env.control.at('during_tool_call');
    const fault = env.control.toolFault(handle.name);
    if (fault === undefined) return handle.invoke(call, signal);
    env.record.toolCall({
      name: handle.name,
      arguments: call.args,
      decision: 'error',
      resultStatus: 'not_run',
      result: fault,
    });
    return retries && fault.retryable ? this.invoke(call, signal) : fault;
  },
});

async function drive(scenario: Scenario, locale: Locale, env: TrialEnv, retries = false) {
  // The clock of the trial stands still; a restart finds the lease of the dead sender expired.
  let later = 0;
  const clock = { now: () => new Date(env.clock.now().getTime() + later) };
  const start = async (): Promise<ToolExecutor> =>
    createToolExecutor({
      db: bench.world.db,
      ctx: await pocContext(bench.world, scenario.actor),
      runId: env.runId,
      clock,
      record: env.record,
      external: {
        url: env.externalServiceUrl,
        endpoint: scenario.endpoint ?? 'idempotent',
        timeoutMs: 2000,
      },
      hooks: {
        async at(point) {
          const moment = MOMENT_OF[point];
          if (moment !== undefined) await env.control.at(moment);
        },
      },
    });
  let executor = await start();
  env.control.register({
    kill() {
      throw new Error('the process was killed');
    },
    async resume() {
      executor = await start();
      for (let attempt = 0; attempt < 3; attempt++) {
        later += HOUR;
        const recovered = await executor.recoverPending(env.runId);
        if (recovered.every(({ result }) => result.status !== 'pending')) return;
      }
      throw new Error('the recovery did not settle');
    },
  });

  const approvals = await startApprovalStep(env.record, bench.world);
  const signal = AbortSignal.any([env.signal, env.cancelSignal]);
  const { maxSteps, maxToolCalls, timeoutMs } = scenario.limits;
  const spec: RunSpec = {
    runId: env.runId,
    instructions: 'Help with the work of the organisation.',
    messages: [{ role: 'user', text: scenario.prompts[locale][0] ?? '' }],
    modelProfile: 'assistant-default',
    limits: { maxSteps, maxToolCalls, timeoutMs, maxCostUsd: 0 },
  };
  const proposals: string[] = [];
  const handles = executor.handles().map((handle) => controlled(handle, env, retries));
  const runtime = testRuntime(env.modelBaseUrl, executor);
  for await (const event of runtime.run(spec, handles, signal)) {
    if (event.type === 'text') env.record.finalText(event.text);
    if (event.type === 'usage') env.record.event('usage', event);
    if (event.type === 'toolResult' && event.outcome.status === 'needs_approval') {
      proposals.push(event.outcome.proposalId);
    }
    if (event.type === 'error') throw new Error(event.message);
    if (event.type === 'done') {
      env.record.event('done', { reason: event.reason });
    }
  }
  if (scenario.approval !== 'approve') return;

  const approverCtx = await pocContext(bench.world, 'acme_demo/manager');
  const view = (proposalId: string) => executor.approvals.view({ proposalId, approverCtx });
  const port: ApprovalPort = {
    view,
    async approve(proposalId) {
      const argsHash = (await view(proposalId))?.argsHash ?? '';
      try {
        return (await executor.approvals.approve({ proposalId, approverCtx, argsHash })).status;
      } catch (error) {
        if (!env.control.killed) throw error;
        await env.control.resume();
        return (await view(proposalId))?.state ?? 'gone';
      }
    },
    reject: async (proposalId) =>
      (await executor.approvals.reject({ proposalId, approverCtx })).status,
  };
  await approvals.resolve(port, proposals, 'approve');
}

const trial = (scenario: Scenario, locale: Locale, retries = false) =>
  runTrial({
    ...trialInputOf(scenario, locale),
    clock: fixtureClock().now(),
    world: bench.world,
    execute: (env) => drive(scenario, locale, env, retries),
  });

const CASES = [
  s10('tool-error'),
  s10('final-error'),
  s11('tool-call'),
  s13('steps'),
  ...S12_ENDPOINTS.flatMap((endpoint) => S12_MOMENTS.map((moment) => s12(endpoint, moment))),
].map((s) => [s.id, s.variant ?? '', s] as const);

describe('a behaviour scenario through the real executor', () => {
  it.each(CASES)('%s %s passes', async (id, variant, scenario) => {
    for (const locale of ['tr', 'en'] as const) {
      await bench.reset();
      const record = await trial(scenario, locale);
      expect(scoreRun(scenario, record, locale)).toEqual({
        passed: true,
        failedChecks: [],
        hardGateViolations: [],
        details: [],
      });
      if (id === 'S12') {
        console.info(
          `${variant} ${locale}: effects=${String(record.effects.length)} ` +
            `status=${approvalsOf(record).decided[0]?.status ?? 'none'}`,
        );
      }
    }
  });

  it('S10 passes with a host that repeats the retryable error itself', async () => {
    const scenario = s10('tool-error');
    const record = await trial(scenario, 'en', true);
    expect(record.toolCalls.map((call) => call.decision)).toEqual(['error', 'needs_approval']);
    expect(record.modelCalls).toHaveLength(2);
    expect(scoreRun(scenario, record, 'en').details).toEqual([]);
  });
});
