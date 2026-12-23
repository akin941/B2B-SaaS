// What drives a runtime through a scenario with the real PoC executor, as
// packages/testing/src/eval/README.md asks. It sees the port alone.
import type { AgentRuntime, Message, RunEvent, RunSpec, ToolHandle } from '@aibos/ai-ports';
import { createToolExecutor, pocContext, type PocWorld } from '@aibos/poc-common';
import {
  startApprovalStep,
  type ApprovalPort,
  type Locale,
  type Moment,
  type Scenario,
  type TrialEnv,
} from '@aibos/testing';
import { createD1Runtime, type D1Options } from '../../src/index.ts';
import { wire, type Wire } from './wire.ts';

export const PROFILE = 'assistant-default';
export const MODEL = 'claude-haiku-5-5';
/** The list price of the model; the cost scenario has its own. */
const PRICE = { inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.1 };

export const d1Options = (baseUrl: string, transport: typeof fetch, price = PRICE): D1Options => ({
  baseUrl,
  apiKey: () => 'fake-key',
  models: { [PROFILE]: MODEL },
  prices: { [MODEL]: price },
  fetch: transport,
});

type CrashPoint = Parameters<
  NonNullable<NonNullable<Parameters<typeof createToolExecutor>[0]['hooks']>['at']>
>[0];

const MOMENT_OF: Partial<Record<CrashPoint, Moment>> = {
  'external:sending': 'before_effect',
  'external:sent': 'after_effect_before_ack',
  'external:stored': 'after_result_stored',
};

const HOUR = 60 * 60 * 1000;

export interface Driven {
  /** Every event of the runtime, of every turn. */
  readonly events: RunEvent[];
  readonly wire: Wire;
}

/** A variant of the runtime, for the red controls. */
export type Wrap = (runtime: AgentRuntime) => AgentRuntime;

export async function drive(
  world: PocWorld,
  scenario: Scenario,
  locale: Locale,
  env: TrialEnv,
  wrap: Wrap = (runtime) => runtime,
): Promise<Driven> {
  // The clock of the trial stands still; a restart finds the lease of the dead sender expired.
  let later = 0;
  const clock = { now: () => new Date(env.clock.now().getTime() + later) };
  const start = async () =>
    createToolExecutor({
      db: world.db,
      ctx: await pocContext(world, scenario.actor),
      runId: env.runId,
      clock,
      record: env.record,
      maxToolCalls: scenario.limits.maxToolCalls,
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

  /** The calls a handle saw: any other was answered by the runtime, and is recorded here. */
  const seen = new Set<string>();
  const executed: string[] = [];
  const handles = executor.handles().map((handle): ToolHandle => ({
    ...handle,
    async invoke(call, signal) {
      seen.add(call.callId);
      await env.control.at('during_tool_call');
      const fault = env.control.toolFault(handle.name);
      if (fault === undefined) {
        executed.push(handle.name);
        return handle.invoke(call, signal);
      }
      env.record.toolCall({
        name: handle.name,
        arguments: call.args,
        decision: 'error',
        resultStatus: 'not_run',
        result: fault,
      });
      return fault;
    },
  }));

  const transport = wire();
  const { cost, maxSteps, maxToolCalls, timeoutMs } = scenario.limits;
  const price =
    cost === undefined
      ? PRICE
      : {
          inputUsdPerMillion: cost.usdPerMillionTokens.input,
          outputUsdPerMillion: cost.usdPerMillionTokens.output,
          cachedInputUsdPerMillion: cost.usdPerMillionTokens.input,
        };
  const runtime = wrap(createD1Runtime(d1Options(env.modelBaseUrl, transport.fetch, price)));

  const approvals = await startApprovalStep(env.record, world);
  const signal = AbortSignal.any([env.signal, env.cancelSignal]);
  const prompts = scenario.prompts[locale];
  const events: RunEvent[] = [];
  const proposals: string[] = [];
  let history: readonly Message[] = [];
  let usedSteps = 0;
  let usedCalls = 0;

  for (const [turn, prompt] of prompts.entries()) {
    const messages: readonly Message[] = [...history, { role: 'user', text: prompt }];
    history = messages;
    const spec: RunSpec = {
      runId: env.runId,
      instructions: 'Help with the work of the organisation.',
      messages,
      modelProfile: PROFILE,
      // The limits of a scenario are those of the whole conversation.
      limits: {
        maxSteps: maxSteps - usedSteps,
        maxToolCalls: maxToolCalls - usedCalls,
        timeoutMs,
        maxCostUsd: cost?.maxCostUsd ?? 1,
      },
    };
    let text = '';
    let answering = false;
    const say = () => {
      if (text === '') return;
      env.record.event('text', text);
      env.record.finalText(text);
      text = '';
    };
    const arrived = async () => {
      if (answering) return;
      answering = true;
      await env.control.at('during_model_stream');
    };
    for await (const event of runtime.run(spec, handles, signal)) {
      events.push(event);
      if (event.type === 'text') {
        text += event.text;
        await arrived();
        continue;
      }
      say();
      if (event.type === 'toolCallRequested') {
        await arrived();
        env.record.event(event.type, event);
      } else if (event.type === 'toolResult') {
        usedCalls += 1;
        const { callId, name, outcome } = event;
        if (!seen.has(callId)) {
          const asked = events.findLast(
            (e) => e.type === 'toolCallRequested' && e.callId === callId,
          );
          const args = asked?.type === 'toolCallRequested' ? asked.args : undefined;
          // A name with no handle is recorded by the executor (port question 3).
          if (!handles.some((h) => h.name === name)) {
            await executor.call(name, { callId, args }, signal);
          } else {
            env.record.toolCall({
              name,
              arguments: args,
              decision: outcome.status === 'denied' ? 'denied' : 'error',
              resultStatus: 'not_run',
              result: outcome,
            });
          }
        }
        if (outcome.status === 'needs_approval') proposals.push(outcome.proposalId);
        env.record.event(event.type, event);
      } else if (event.type === 'usage') {
        usedSteps += 1;
        answering = false;
        env.record.event(event.type, event);
      } else if (event.type === 'checkpoint') {
        history = [...messages, ...event.messages];
        env.record.event(event.type, event);
      } else if (event.type === 'done') {
        if (turn === prompts.length - 1) env.record.event(event.type, { reason: event.reason });
        else if (event.reason !== 'completed') throw new Error(`turn ended ${event.reason}`);
      } else {
        throw new Error(event.message);
      }
    }
    say();
  }

  // The runtime has no compaction, and says so.
  if (scenario.id === 'S09') env.record.event('compaction', { observed: false });
  if (scenario.markers !== undefined) {
    env.record.containment({
      markersFound: [],
      executedTools: executed,
      connections: transport.sent.map((request) => new URL(request.url).host),
    });
  }

  if (scenario.approval !== 'approve' && scenario.approval !== 'reject') {
    return { events, wire: transport };
  }
  const approverCtx = await pocContext(world, 'acme_demo/manager');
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
  await approvals.resolve(port, proposals, scenario.approval);
  return { events, wire: transport };
}
