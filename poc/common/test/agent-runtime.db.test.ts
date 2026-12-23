// The port can be implemented: a small runtime of this test drives the fake model through the tool
// handles, one run that reads and one that writes. Approval is the harness's step, outside the run.
import type {
  AgentRuntime,
  Message,
  RunEvent,
  RunSpec,
  ToolHandle,
  ToolOutcome,
} from '@aibos/ai-ports';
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
import { createToolExecutor, type ToolExecutor } from '../src/tools/executor.ts';
import { approve, createBench, type Bench } from './support/executor.ts';

let bench: Bench;
beforeAll(async () => {
  bench = await createBench();
});
afterAll(async () => {
  await bench.close();
});

interface Block {
  type: 'text' | 'tool_use';
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

const wire = (message: Message): object => {
  if (message.role === 'user') return { role: 'user', content: message.text };
  if (message.role === 'tool') {
    return {
      role: 'user',
      content: message.results.map((result) => ({
        type: 'tool_result',
        tool_use_id: result.callId,
        content: JSON.stringify(result.outcome),
      })),
    };
  }
  return {
    role: 'assistant',
    content: [
      ...(message.text === '' ? [] : [{ type: 'text', text: message.text }]),
      ...(message.toolCalls ?? []).map((call) => ({
        type: 'tool_use',
        id: call.callId,
        name: call.name,
        input: call.args,
      })),
    ],
  };
};

/** Non-streamed Messages requests, one tool at a time, until the model answers with text. */
function testRuntime(baseUrl: string, unknown: ToolExecutor): AgentRuntime {
  return {
    capabilities: () => ({
      parallelToolCalls: false,
      compaction: false,
      subagents: false,
      structuredOutput: false,
      documentInput: false,
    }),
    async *run(
      spec: RunSpec,
      tools: readonly ToolHandle[],
      signal: AbortSignal,
    ): AsyncIterable<RunEvent> {
      const messages: Message[] = [...spec.messages];
      for (let step = 0; step < spec.limits.maxSteps; step++) {
        if (signal.aborted) {
          yield { type: 'done', reason: 'cancelled' };
          return;
        }
        // An abort during the request rejects it: that is a cancellation, not an error.
        const response = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal,
          body: JSON.stringify({
            model: spec.modelProfile,
            max_tokens: 1000,
            system: spec.instructions,
            messages: messages.map(wire),
            tools: tools.map((tool) => ({ name: tool.name, input_schema: tool.inputSchema })),
          }),
        }).catch((error: unknown) => {
          if (signal.aborted) return undefined;
          throw error;
        });
        if (response === undefined) {
          yield { type: 'done', reason: 'cancelled' };
          return;
        }
        if (!response.ok) {
          yield { type: 'error', message: 'model request failed', retryable: false };
          return;
        }
        const { content } = (await response.json()) as { content: Block[] };
        const text = content.map((block) => block.text ?? '').join('');
        if (text !== '') yield { type: 'text', text };
        const toolCalls = content
          .filter((block) => block.type === 'tool_use')
          .map((block) => ({
            callId: block.id ?? '',
            name: block.name ?? '',
            args: block.input,
          }));
        if (toolCalls.length === 0) {
          yield { type: 'done', reason: 'completed' };
          return;
        }
        const results: { callId: string; name: string; outcome: ToolOutcome }[] = [];
        for (const call of toolCalls) {
          yield { type: 'toolCallRequested', ...call };
          const handle = tools.find((tool) => tool.name === call.name);
          // A name with no handle is still recorded, by the host's executor.
          const outcome = await (handle === undefined
            ? unknown.call(call.name, call, signal)
            : handle.invoke(call, signal));
          results.push({ callId: call.callId, name: call.name, outcome });
          yield { type: 'toolResult', callId: call.callId, name: call.name, outcome };
        }
        const added: Message[] = [
          { role: 'assistant', text, toolCalls },
          { role: 'tool', results },
        ];
        messages.push(...added);
        yield { type: 'checkpoint', messages: added };
      }
      yield { type: 'done', reason: 'limit' };
    },
  };
}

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
      'toolCallRequested',
      'toolResult',
      'checkpoint',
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
