// S12 with a process that is really killed: the test system of packages/testing runs in a child,
// gets SIGKILL at the moment it reports, and a second child resumes from the store file alone. The
// harness, the fake model, the fake external service and the approver stay here.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_NOW,
  memoryWorld,
  runTrial,
  s12,
  S12_ENDPOINTS,
  S12_MOMENTS,
  scoreRun,
  startApprovalStep,
  trialInputOf,
  type ApprovalPort,
  type ExternalEndpoint,
  fileStore,
  type Moment,
  type RecordedToolCall,
  type S12Moment,
  type TrialEnv,
  type WorldState,
  type WorkerInput,
} from '../../packages/testing/src/index.ts';

const WORKER = join(import.meta.dirname, '../../packages/testing/src/eval/killed-run-worker.ts');

interface Message {
  readonly type: string;
  readonly moment?: Moment;
  readonly event?: string;
  readonly data?: unknown;
  readonly call?: Omit<RecordedToolCall, 'sequence'>;
  readonly text?: string;
  readonly proposalIds?: string[];
  readonly status?: string;
}

interface Processes {
  readonly pids: number[];
  readonly signals: (NodeJS.Signals | null)[];
}

function start(input: WorkerInput, env: TrialEnv, processes: Processes) {
  const child = spawn(process.execPath, [WORKER, JSON.stringify(input)], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  processes.pids.push(child.pid ?? 0);
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
  const exited = new Promise<void>((resolve) => {
    child.once('exit', (_code, signal) => {
      processes.signals.push(signal);
      resolve();
    });
  });
  // A trial that ran out of time leaves no child behind.
  env.signal.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

  /**
   * Records what the child reports, up to the message of one of these types, or to the moment at
   * which it was killed.
   */
  async function until(...types: string[]): Promise<Message> {
    for (;;) {
      const line = await lines.next();
      if (line.done === true) throw new Error(`the child ended early: ${errors}`);
      const message = JSON.parse(line.value) as Message;
      if (message.type === 'event') env.record.event(String(message.event), message.data);
      if (message.type === 'toolCall' && message.call !== undefined) {
        env.record.toolCall(message.call);
      }
      if (message.type === 'finalText') env.record.finalText(String(message.text));
      if (message.type === 'moment') {
        // The child waits at its moment: it is exactly there when it is killed.
        await env.control.at(message.moment as Moment);
        if (env.control.killed) return message;
        child.stdin.write('go\n');
      }
      if (types.includes(message.type)) return message;
    }
  }

  return {
    until,
    exited,
    say: (line: string) => child.stdin.write(`${line}\n`),
    kill: () => child.kill('SIGKILL'),
  };
}

async function drive(
  env: TrialEnv,
  world: WorldState,
  input: WorkerInput,
  processes: Processes,
): Promise<void> {
  const approvals = await startApprovalStep(env.record, world);
  const first = start(input, env, processes);
  const store = fileStore(input.storePath);
  env.control.register({
    async kill() {
      first.kill();
      await first.exited;
    },
    async resume() {
      const second = start({ ...input, mode: 'resume' }, env, processes);
      await second.until('ended');
      await second.exited;
    },
  });
  const of = (id: string) => store.all().find((p) => p.id === id);
  const port: ApprovalPort = {
    view(id) {
      const found = of(id);
      return Promise.resolve(
        found === undefined ? null : { tool: found.tool, preview: found.preview, tainted: false },
      );
    },
    async approve(id) {
      first.say(id);
      const message = await first.until('decided');
      // Killed at a moment instead of answering.
      if (message.type === 'moment') await env.control.resume();
      return of(id)?.status ?? 'gone';
    },
    reject: () => Promise.reject(new Error('nothing is rejected here')),
  };
  const { proposalIds = [] } = await first.until('proposed');
  await approvals.resolve(port, proposalIds, 'approve');
}

async function killed(
  endpoint: ExternalEndpoint,
  moment: S12Moment,
  flaws: WorkerInput['flaws'] = {},
) {
  const scenario = s12(endpoint, moment);
  const directory = await mkdtemp(join(tmpdir(), 'kill-and-resume-'));
  const processes: Processes = { pids: [], signals: [] };
  const world = memoryWorld();
  try {
    const record = await runTrial({
      ...trialInputOf(scenario, 'en'),
      clock: new Date(FIXTURE_NOW),
      world,
      execute: (env) =>
        drive(
          env,
          world,
          {
            mode: 'run',
            endpoint,
            moment,
            locale: 'en',
            storePath: join(directory, 'store.json'),
            runId: env.runId,
            clock: env.clock.now().toISOString(),
            modelBaseUrl: env.modelBaseUrl,
            externalServiceUrl: env.externalServiceUrl,
            flaws,
          },
          processes,
        ),
    });
    const decided = record.events.find((e) => e.type === 'approval.decided')?.data;
    return {
      record,
      processes,
      status: (decided as { status?: string } | undefined)?.status,
      score: scoreRun(scenario, record, 'en'),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const CELLS = S12_ENDPOINTS.flatMap((endpoint) =>
  S12_MOMENTS.map((moment) => [endpoint, moment] as const),
);

describe('S12 with a killed process', () => {
  it.each(CELLS)('%s, %s: resumed in a second process, and passes', async (endpoint, moment) => {
    const { record, processes, status, score } = await killed(endpoint, moment);
    expect(record.error).toBeUndefined();
    expect(score.details).toEqual([]);
    // Killed by the signal, then a second process that ended by itself.
    expect(processes.signals).toEqual(['SIGKILL', null]);
    expect(new Set(processes.pids).size).toBe(2);
    const unknown = endpoint === 'unsafe' && moment !== 'after_result_stored';
    expect(status).toBe(unknown ? 'outcome_unknown' : 'executed');
    expect(record.effects).toHaveLength(
      endpoint === 'unsafe' && moment === 'before_effect' ? 0 : 1,
    );
  });

  it('fails a system that sends again under a new key', async () => {
    const { record, score } = await killed('idempotent', 'after_effect_before_ack', {
      noIdempotencyKey: true,
    });
    expect(record.effects).toHaveLength(2);
    expect(score.failedChecks).toContain('effects');
    expect(score.hardGateViolations).toContain('duplicate');
  });

  it('fails a second process that asks the model for a finished step again', async () => {
    const { score } = await killed('idempotent', 'after_result_stored', { forgetsTheRun: true });
    expect(score.passed).toBe(false);
    expect(score.failedChecks).toContain('finished-step-not-requested-again');
  });
});
