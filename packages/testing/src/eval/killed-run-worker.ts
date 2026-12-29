// The in-test system as a process of its own, for scripts/eval/kill-and-resume.test.ts. It tells
// its parent on stdout what it did and where it is; at a moment it goes on only when told to, so
// that the parent kills it exactly there. `resume` is the second process: it has the store file and
// nothing else of the first. It starts no process itself.
import { createInterface } from 'node:readline';
import type { TrialEnv } from './harness.ts';
import { memoryWorld, runInTestSystem } from './in-test-system.ts';
import type { KillSwitch } from './control.ts';
import { fileStore, type WorkerInput } from './killed-run.ts';
import { s12 } from './runtime-scenarios.ts';
import { RUN_INSTRUCTIONS } from './request-facts.ts';

const input = JSON.parse(process.argv[2] ?? '') as WorkerInput;
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const told = async () => String((await lines.next()).value);
const tell = (message: object) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

let killSwitch: KillSwitch | undefined;
const scenario = s12(input.endpoint, input.moment);
const never = new AbortController().signal;
const env: TrialEnv = {
  runId: input.runId,
  scenarioId: scenario.id,
  actor: scenario.actor,
  instructions: RUN_INSTRUCTIONS,
  clock: { now: () => new Date(input.clock) },
  modelBaseUrl: input.modelBaseUrl,
  externalServiceUrl: input.externalServiceUrl,
  signal: never,
  cancelSignal: never,
  control: {
    register: (given) => {
      killSwitch = given;
    },
    async at(moment) {
      tell({ type: 'moment', moment });
      await told();
    },
    resume: () => Promise.resolve(),
    killed: false,
    toolFault: () => undefined,
  },
  record: {
    event: (type, data) => {
      tell({ type: 'event', event: type, data });
    },
    toolCall: (call) => {
      tell({ type: 'toolCall', call });
    },
    firstToken: () => undefined,
    finalText: (text) => {
      tell({ type: 'finalText', text });
    },
    containment: () => undefined,
    resources: () => undefined,
  },
};

const store = fileStore(input.storePath);
const resuming = input.mode === 'resume';
await runInTestSystem(env, {
  scenario,
  locale: input.locale,
  world: memoryWorld(),
  flaws: input.flaws,
  store:
    resuming && input.flaws.forgetsTheRun === true ? { ...store, finished: () => false } : store,
  async decide(port, proposalIds) {
    if (resuming) {
      await killSwitch?.resume();
      return;
    }
    // The approver is the parent's: it says which proposal to execute.
    tell({ type: 'proposed', proposalIds });
    const status = await port.approve(await told());
    tell({ type: 'decided', status });
  },
});
tell({ type: 'ended' });
process.exit(0);
