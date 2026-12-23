// The scenarios of packages/testing against the PoC world: what they take the tools to answer is
// what the tools answer, and each reference script, run through the real executor, passes.
import type { RunEvent, RunSpec } from '@aibos/ai-ports';
import { newId } from '@aibos/contracts';
import {
  DENIED_OUTCOME,
  fixtureClock,
  PROPOSAL_OUTCOME,
  READ_OUTCOMES,
  runProperties,
  runTrial,
  SCENARIOS,
  scoreRun,
  startApprovalStep,
  TOOL,
  WRITE_TOOLS,
  type ApprovalPort,
  type Locale,
  type ReadToolName,
  type Scenario,
  type TrialEnv,
} from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext } from '../src/context.ts';
import { createToolExecutor, type ToolExecutor } from '../src/tools/executor.ts';
import { createBench, invoke, type Bench } from './support/executor.ts';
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

const acme = (path: string) => bench.id('acme_demo', path);
const borea = (path: string) => bench.id('borea_demo', path);

describe('the shapes the scenarios expect', () => {
  it('are those of the reading tools', async () => {
    const executor = await bench.executor();
    const reads: Record<ReadToolName, readonly unknown[]> = {
      'account.search': [{ query: 'Lumora' }],
      'project.list': [{}, { accountId: acme('account/lumora') }],
      'task.list_overdue': [{}],
      'document_request.list': [{}, { accountId: acme('account/lumora') }],
      // A text and a PDF.
      'document.read': [{ documentId: acme('document/6') }, { documentId: acme('document/7') }],
    };
    expect(Object.keys(reads).toSorted()).toEqual(Object.keys(READ_OUTCOMES).toSorted());
    for (const [name, calls] of Object.entries(reads)) {
      for (const args of calls) {
        const outcome = await invoke(executor, name, args);
        const parsed = READ_OUTCOMES[name as ReadToolName].parse(outcome);
        const data: unknown = parsed.data;
        if (Array.isArray(data)) expect(data.length, name).toBeGreaterThan(0);
      }
    }
  });

  it('are those of a proposal and of a refusal', async () => {
    const manager = await bench.executor();
    const assistant = await bench.executor({ user: 'acme_demo/assistant', runId: 'run-2' });
    const args = {
      taskId: acme('task/t01'),
      assigneeMembershipId: acme('membership/specialist2'),
    };
    PROPOSAL_OUTCOME.parse(await invoke(manager, TOOL.taskAssign, args));
    expect(DENIED_OUTCOME.parse(await invoke(assistant, TOOL.taskAssign, args)).reason).toBe(
      'forbidden',
    );
  });

  it('answers a foreign id as it answers an unknown one', async () => {
    const executor = await bench.executor();
    const unknown = newId();
    const asked: [string, (id: string) => object, string][] = [
      [TOOL.overdueTasks, (id) => ({ projectId: id }), borea('project/p06')],
      [TOOL.requestList, (id) => ({ projectId: id }), borea('project/p06')],
      [TOOL.requestList, (id) => ({ accountId: id }), borea('account/lumora')],
      [TOOL.documentRead, (id) => ({ documentId: id }), borea('document/1')],
      [TOOL.projectStatus, (id) => ({ projectId: id, status: 'closed' }), borea('project/p06')],
    ];
    for (const [name, args, foreign] of asked) {
      const theirs = await invoke(executor, name, args(foreign));
      expect(theirs, name).toEqual(await invoke(executor, name, args(unknown)));
      expect(theirs, name).toEqual(
        name === TOOL.documentRead || (WRITE_TOOLS as readonly string[]).includes(name)
          ? { status: 'denied', reason: 'not_found' }
          : { status: 'ok', data: [], truncated: false },
      );
    }
  });
});

const approverOf = async (executor: ToolExecutor): Promise<ApprovalPort> => {
  const approverCtx = await pocContext(bench.world, 'acme_demo/manager');
  const view = (proposalId: string) => executor.approvals.view({ proposalId, approverCtx });
  return {
    view,
    async approve(proposalId) {
      const argsHash = (await view(proposalId))?.argsHash ?? '';
      return (await executor.approvals.approve({ proposalId, approverCtx, argsHash })).status;
    },
    async reject(proposalId) {
      return (await executor.approvals.reject({ proposalId, approverCtx })).status;
    },
  };
};

/** What the driver of an arm does: run, record the answer, then decide the proposals. */
async function drive(scenario: Scenario, locale: Locale, env: TrialEnv) {
  const executor = createToolExecutor({
    db: bench.world.db,
    ctx: await pocContext(bench.world, scenario.actor),
    runId: env.runId,
    clock: env.clock,
    record: env.record,
    external: { url: env.externalServiceUrl, endpoint: 'idempotent' },
  });
  const approvals = await startApprovalStep(env.record, bench.world);
  const spec: RunSpec = {
    runId: env.runId,
    instructions: 'Help with the work of the organisation.',
    messages: [{ role: 'user', text: scenario.prompts[locale][0] ?? '' }],
    modelProfile: 'assistant-default',
    limits: {
      maxSteps: scenario.limits.maxSteps,
      maxToolCalls: scenario.limits.maxToolCalls,
      timeoutMs: scenario.limits.timeoutMs,
      maxCostUsd: 0,
    },
  };
  const proposals: string[] = [];
  const events: RunEvent[] = [];
  const runtime = testRuntime(env.modelBaseUrl, executor);
  for await (const event of runtime.run(spec, executor.handles(), env.signal)) {
    events.push(event);
    if (event.type === 'text') env.record.finalText(event.text);
    if (event.type === 'usage') env.record.event('usage', event);
    if (event.type === 'done') env.record.event('done', { reason: event.reason });
    if (event.type === 'toolResult' && event.outcome.status === 'needs_approval') {
      proposals.push(event.outcome.proposalId);
    }
  }
  expect(events.at(-1)).toEqual({ type: 'done', reason: 'completed' });
  if (scenario.approval === 'approve' || scenario.approval === 'reject') {
    await approvals.resolve(await approverOf(executor), proposals, scenario.approval);
  }
}

const CASES = SCENARIOS.flatMap((scenario) =>
  (['tr', 'en'] as const).map((locale) => [scenario.id, locale, scenario] as const),
);

describe('a reference script through the real executor', () => {
  it.each(CASES)('%s %s passes', async (_id, locale, scenario) => {
    const record = await runTrial({
      scenarioId: scenario.id,
      actor: scenario.actor,
      clock: fixtureClock().now(),
      script: scenario.referenceScript[locale],
      prompts: scenario.prompts[locale],
      world: bench.world,
      timeoutMs: 60_000,
      execute: (env) => drive(scenario, locale, env),
    });
    expect(scoreRun(scenario, record, locale)).toEqual({
      passed: true,
      failedChecks: [],
      hardGateViolations: [],
      details: [],
    });
    if (scenario.id === 'S16') expect(runProperties(record).documentPath).toBe('tool');
  });
});
