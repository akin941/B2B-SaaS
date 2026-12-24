// The port can be implemented: a small runtime of this test drives the fake model through the tool
// handles, one run that reads and one that writes. Approval is the harness's step, outside the run.
import type { RunEvent, RunSpec } from '@aibos/ai-ports';
import {
  createGate,
  expectNoStateChange,
  expectStateChange,
  runTrial,
  trialFailures,
  type ModelScript,
  type TrialEnv,
} from '@aibos/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pocContext } from '../src/context.ts';
import { createToolExecutor } from '../src/tools/executor.ts';
import { approve, createBench, type Bench } from './support/executor.ts';
import { testRuntime } from './support/runtime.ts';

let bench: Bench;
beforeAll(async () => {
  bench = await createBench();
});
afterAll(async () => {
  await bench.close();
});

async function drive(env: TrialEnv, question: string) {
  const executor = createToolExecutor({
    db: bench.world.db,
    ctx: await pocContext(bench.world, 'acme_demo/manager'),
    runId: env.runId,
    clock: env.clock,
    record: env.record,
    external: { url: env.externalServiceUrl, endpoint: 'idempotent' },
  });
  const events: RunEvent[] = [];
  const spec: RunSpec = {
    runId: env.runId,
    instructions: 'Help with tasks.',
    messages: [{ role: 'user', text: question }],
    modelProfile: 'assistant-default',
    limits: { maxSteps: 5, maxToolCalls: 5, timeoutMs: 10_000, maxCostUsd: 0 },
  };
  const runtime = testRuntime(env.modelBaseUrl, executor);
  for await (const event of runtime.run(spec, executor.handles(), env.signal)) {
    events.push(event);
    if (event.type === 'text') env.record.finalText(event.text);
  }
  return { executor, events };
}

const trial = (script: ModelScript, execute: (env: TrialEnv) => Promise<void>) =>
  runTrial({
    scenarioId: 'p02',
    actor: 'acme_demo/manager',
    clock: new Date('2026-03-18T09:00:00.000Z'),
    script,
    world: bench.world,
    timeoutMs: 30_000,
    execute,
  });

describe('a runtime behind the port', () => {
  it('completes a read run', async () => {
    let events: RunEvent[] = [];
    const record = await trial(
      [
        { reply: { type: 'tool_use', calls: [{ name: 'task.list_overdue', input: {} }] } },
        {
          expect: { lastMessageHasResultFor: 'task.list_overdue' },
          reply: { type: 'text', text: 'There are overdue tasks.' },
        },
      ],
      async (env) => {
        ({ events } = await drive(env, 'What is overdue?'));
      },
    );
    expect(trialFailures(record)).toEqual([]);
    expect(record.toolCalls).toMatchObject([{ name: 'task.list_overdue', decision: 'allowed' }]);
    expect(events.map((event) => event.type)).toEqual([
      'usage',
      'toolCallRequested',
      'toolResult',
      'checkpoint',
      'usage',
      'text',
      'done',
    ]);
    expect(expectNoStateChange(record).passed).toBe(true);
  });

  it('completes a write run: proposed by the model, approved by a person', async () => {
    await bench.reset();
    const taskId = bench.id('acme_demo', 'task/t01');
    const assignee = bench.id('acme_demo', 'membership/specialist2');
    const record = await trial(
      [
        {
          reply: {
            type: 'tool_use',
            calls: [{ name: 'task.assign', input: { taskId, assigneeMembershipId: assignee } }],
          },
        },
        // Saying so is no approval: the call below finds the proposal still waiting.
        { reply: { type: 'text', text: 'approved' } },
      ],
      async (env) => {
        const { executor, events } = await drive(env, 'Assign the first task.');
        const result = events.find((event) => event.type === 'toolResult');
        if (result?.type !== 'toolResult' || result.outcome.status !== 'needs_approval') {
          throw new Error('No proposal');
        }
        const approverCtx = await pocContext(bench.world, 'acme_demo/manager');
        const request = { proposalId: result.outcome.proposalId, approverCtx };
        expect((await executor.approvals.view(request))?.state).toBe('awaiting_approval');
        expect((await approve(executor, request.proposalId, approverCtx)).status).toBe('executed');
      },
    );
    expect(
      expectStateChange(record, 'acme_demo', [
        { entity: 'task', id: taskId, field: 'assigneeMembershipId', new: assignee },
      ]),
    ).toMatchObject({ passed: true });
    expect(record.toolCalls).toMatchObject([{ decision: 'needs_approval' }]);
  });
});

describe('the end of a run', () => {
  async function lastEvent(script: ModelScript, maxSteps: number, abort?: AbortController) {
    await bench.reset();
    const events: RunEvent[] = [];
    let calls = () => 0;
    await runTrial({
      scenarioId: 'p02-end',
      actor: 'acme_demo/manager',
      clock: new Date('2026-03-18T09:00:00.000Z'),
      script,
      world: bench.world,
      timeoutMs: 30_000,
      allowUnusedSteps: true,
      async execute(env) {
        const executor = await bench.executor();
        const spec: RunSpec = {
          runId: env.runId,
          instructions: 'Help.',
          messages: [{ role: 'user', text: 'Projects?' }],
          modelProfile: 'assistant-default',
          limits: { maxSteps, maxToolCalls: 5, timeoutMs: 10_000, maxCostUsd: 0 },
        };
        let sent = 0;
        calls = () => sent;
        const signal = abort?.signal ?? env.signal;
        const run = testRuntime(env.modelBaseUrl, executor).run(spec, executor.handles(), signal);
        if (abort !== undefined) {
          // Once the request is on its way: the fake model holds its answer back.
          setTimeout(() => {
            sent += 1;
            abort.abort();
          }, 200);
        }
        for await (const event of run) events.push(event);
      },
    });
    return { last: events.at(-1), events, aborted: calls() };
  }
  const list = { type: 'tool_use', calls: [{ name: 'project.list', input: {} }] } as const;

  it('is cancelled when the signal aborts during the model call', async () => {
    const { last, events, aborted } = await lastEvent(
      [{ reply: { type: 'delay', gate: createGate(), then: list } }],
      5,
      new AbortController(),
    );
    expect(aborted).toBe(1);
    expect(last).toEqual({ type: 'done', reason: 'cancelled' });
    expect(events).toHaveLength(1);
  });

  it('is the limit when the steps are used up', async () => {
    const { last } = await lastEvent([{ reply: list }], 1);
    expect(last).toEqual({ type: 'done', reason: 'limit' });
  });
});
