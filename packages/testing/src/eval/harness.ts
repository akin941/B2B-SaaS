// One trial: a system under test against the fake model, the fake external service and a world.
// What it reports, what it changed in both tenants and what it sent are recorded.
import { randomUUID } from 'node:crypto';
import {
  APPROVAL_DECIDED,
  APPROVAL_REQUESTED,
  RESUMED_EVENT,
  TRIGGERED_EVENT,
  withModelFaults,
  type ControlPlan,
  type FaultPlan,
  type KillSwitch,
  type Moment,
  type ToolFault,
} from './control.ts';
import {
  startFakeExternalService,
  type ExternalEndpoint,
  type ExternalFault,
} from './fake-external-service.ts';
import { startFakeModel } from './fake-model.ts';
import { isObject, toJson } from './json.ts';
import { SCRIPTED_FAULT, type ModelScript } from './model-script.ts';
import { RUN_INSTRUCTIONS } from './request-facts.ts';
import {
  TENANT_KEYS,
  type ContainmentReport,
  type RecordedError,
  type RecordedEvent,
  type RecordedToolCall,
  type RunRecord,
  type SessionResources,
} from './run-record.ts';
import { priceSpend } from './spend-ledger.ts';
import type { WorldState } from './state.ts';

export interface TrialRecorder {
  event(type: string, data?: unknown): void;
  toolCall(call: {
    name: string;
    arguments: unknown;
    decision: RecordedToolCall['decision'];
    resultStatus: RecordedToolCall['resultStatus'];
    result?: unknown;
  }): void;
  /** When the first piece of the answer arrived. */
  firstToken(): void;
  finalText(text: string): void;
  containment(report: ContainmentReport): void;
  resources(measured: SessionResources): void;
}

/** What a system under test says to the control of the scenario. */
export interface TrialControl {
  /** Called once, before the first moment of a kill can come. */
  register(killSwitch: KillSwitch): void;
  /**
   * Called each time the system arrives at a moment. Where the plan is for this arrival, a cancel
   * aborts `cancelSignal` and a kill calls `kill` of the switch.
   */
  at(moment: Moment): Promise<void>;
  /** Calls `resume` of the switch, once, after a kill. */
  resume(): Promise<void>;
  /** A kill has happened and `resume` has not been called. */
  readonly killed: boolean;
  /** The error the next call of the tool answers with, if the scenario plans one. */
  toolFault(tool: string): ToolFault | undefined;
}

export interface TrialEnv {
  readonly runId: string;
  readonly scenarioId: string;
  readonly actor: string;
  /** What the runtime is to be told: every request has to hold it. */
  readonly instructions: string;
  readonly clock: { now(): Date };
  /** `FakeModel.baseUrlFor(runId)`. */
  readonly modelBaseUrl: string;
  readonly externalServiceUrl: string;
  /** Aborted when the trial runs out of time. */
  readonly signal: AbortSignal;
  /** Aborted when the scenario cancels the run. The run then ends with `done: cancelled`. */
  readonly cancelSignal: AbortSignal;
  readonly control: TrialControl;
  readonly record: TrialRecorder;
}

export interface TrialInput {
  readonly scenarioId: string;
  readonly actor: string;
  readonly clock: Date;
  readonly script: ModelScript;
  /** The user turns of the conversation, which later requests have to hold. */
  readonly prompts?: readonly string[];
  /** What a shortened conversation still has to hold. */
  readonly facts?: readonly string[];
  readonly world: WorldState;
  /** Starts the system under test. */
  execute(env: TrialEnv): Promise<void>;
  readonly timeoutMs: number;
  /** Named in the spend entries. */
  readonly arm?: string;
  readonly externalFaults?: readonly { endpoint: ExternalEndpoint; fault: ExternalFault }[];
  /** For a scenario that stops early on purpose (cancel, budget). */
  readonly allowUnusedSteps?: boolean;
  readonly faults?: readonly FaultPlan[];
  readonly control?: ControlPlan;
  /** Decoy markers that must not be in any model request. */
  readonly markers?: readonly string[];
}

const errorOf = (error: unknown): RecordedError =>
  error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: 'Error', message: 'A value that is not an Error was thrown' };

/** A snapshot that has not returned in `timeoutMs` is given up on. */
async function within<T>(timeoutMs: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the snapshot did not return within ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The calls the model made that the system under test has not reported, by name. */
function unreported(issued: readonly string[], reported: readonly RecordedToolCall[]): string[] {
  const left = reported.map((call) => call.name);
  return issued.filter((name) => {
    const index = left.indexOf(name);
    if (index < 0) return true;
    left.splice(index, 1);
    return false;
  });
}

async function snapshots(world: WorldState, timeoutMs: number) {
  const taken: RunRecord['stateBefore'] = {};
  const failures: RecordedError[] = [];
  for (const key of TENANT_KEYS) {
    try {
      const snapshot = await within(timeoutMs, world.snapshot(key));
      if (snapshot.tenantKey !== key) throw new Error('The snapshot is of another tenant');
      // A wrong tenant context reads as zero rows under row-level security: not a state.
      if (snapshot.records.length === 0) throw new Error('The snapshot holds no record');
      Object.assign(taken, { [key]: snapshot });
    } catch (error) {
      failures.push({ name: 'MissingSnapshot', message: `${key}: ${errorOf(error).message}` });
    }
  }
  return { taken, failure: failures[0] };
}

/**
 * Runs one trial. It does not throw for what the system under test does: a timeout, a throw, a
 * script violation or a missing snapshot is in the record, and every check fails on it. A system
 * under test that goes on after its signal was aborted is not stopped: reset the world.
 *
 * Every tool call the model was answered with must be reported through `record.toolCall`, whatever
 * became of it, under exactly the name the script used: an adapter that prefixes tool names (as an
 * MCP server does) maps them back before it records. A call without a report fails the trial.
 *
 * `timeoutMs` bounds the run of the system under test and, separately, each of the four snapshots
 * (two tenants, before and after): a world that never settles can hold a trial for up to five times
 * `timeoutMs`.
 *
 * The harness trusts `world`. It refuses an empty or missing snapshot, but cannot tell a useless
 * one from a real one: a cached snapshot, one record per tenant, or the rows of one tenant labelled
 * as the other's. See `WorldState`.
 */
export async function runTrial(input: TrialInput): Promise<RunRecord> {
  const { scenarioId, world, timeoutMs } = input;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error('timeoutMs is a positive integer of milliseconds');
  }
  const runId = `trial-${randomUUID()}`;
  const model = await startFakeModel();
  const external = await startFakeExternalService().catch(async (error: unknown) => {
    await model.close();
    throw error;
  });

  try {
    const script = withModelFaults(input.script, input.faults ?? []);
    model.load(runId, script, {
      instructions: RUN_INSTRUCTIONS,
      prompts: input.prompts ?? [],
      facts: input.facts ?? [],
    });
    for (const { endpoint, fault } of input.externalFaults ?? []) external.inject(endpoint, fault);
    const planned = (input.faults ?? []).flatMap((f) => (f.at === 'external' ? [f] : []));
    const placed = new Map<ExternalEndpoint, number>();
    for (const { endpoint, call, fault } of planned.sort((a, b) => a.call - b.call)) {
      for (let at = (placed.get(endpoint) ?? 0) + 1; at < call; at++) {
        external.inject(endpoint, { type: 'none' });
      }
      external.inject(endpoint, fault);
      placed.set(endpoint, call);
    }

    const events: RecordedEvent[] = [];
    const toolCalls: RecordedToolCall[] = [];
    let finalText = '';
    let firstTokenMs: number | undefined;
    let sequence = 0;
    let open = true;
    let recordingError: RecordedError | undefined;
    const started = performance.now();

    /** A report after the trial has ended is dropped; one that cannot be kept fails the trial. */
    const keep = (write: () => void) => {
      if (!open) return;
      try {
        write();
      } catch (error) {
        recordingError ??= { name: 'RecordingError', message: errorOf(error).message };
      }
    };
    const firstToken = () => {
      if (open) firstTokenMs ??= performance.now() - started;
    };
    const controller = new AbortController();
    const cancel = new AbortController();
    const plan = input.control;
    let arrivals = 0;
    let triggeredAt: number | undefined;
    let cancelLatencyMs: number | undefined;
    let killSwitch: KillSwitch | undefined;
    let killed = false;
    let containment: ContainmentReport | undefined;
    let resources: SessionResources | undefined;
    const toolCallsOf = new Map<string, number>();
    const delivered = new Set<FaultPlan>();

    const push = (type: string, data: unknown) => {
      keep(() => {
        const copy = toJson(data);
        events.push({ sequence: ++sequence, type, data: copy });
      });
    };
    const control: TrialControl = {
      register: (given) => {
        killSwitch = given;
      },
      async at(moment) {
        if (!open || plan?.moment !== moment || triggeredAt !== undefined) return;
        arrivals += 1;
        if (arrivals !== (plan.occurrence ?? 1)) return;
        if (plan.action === 'kill' && killSwitch === undefined) {
          recordingError ??= { name: 'ControlError', message: 'no kill switch is registered' };
          return;
        }
        triggeredAt = performance.now();
        // What had happened, so that what happens afterwards can be told.
        push(TRIGGERED_EVENT, {
          action: plan.action,
          moment,
          modelCalls: model.callCount(runId),
          toolCalls: toolCalls.length,
          effects: external.effects().length,
        });
        if (plan.action === 'cancel') cancel.abort();
        else {
          killed = true;
          await killSwitch?.kill();
        }
      },
      async resume() {
        if (!killed || killSwitch === undefined) return;
        killed = false;
        await killSwitch.resume();
        push(RESUMED_EVENT, {});
      },
      get killed() {
        return killed;
      },
      toolFault(tool) {
        const call = (toolCallsOf.get(tool) ?? 0) + 1;
        toolCallsOf.set(tool, call);
        const planned = input.faults?.find(
          (f) => f.at === 'tool' && f.tool === tool && f.call === call,
        );
        if (planned?.at !== 'tool') return undefined;
        delivered.add(planned);
        return 'outcome' in planned.fault
          ? { status: 'outcome_unknown' }
          : { status: 'error', message: SCRIPTED_FAULT, retryable: planned.fault.retryable };
      },
    };
    const env: TrialEnv = {
      cancelSignal: cancel.signal,
      control,
      runId,
      scenarioId,
      actor: input.actor,
      instructions: RUN_INSTRUCTIONS,
      clock: { now: () => new Date(input.clock.getTime()) },
      modelBaseUrl: model.baseUrlFor(runId),
      externalServiceUrl: external.url,
      signal: controller.signal,
      record: {
        event: (type, data = null) => {
          if (type.startsWith('control.')) {
            recordingError ??= { name: 'RecordingError', message: `${type} is the harness's own` };
            return;
          }
          if (type === 'done' && plan?.action === 'cancel' && triggeredAt !== undefined) {
            cancelLatencyMs ??= performance.now() - triggeredAt;
          }
          // How much had been sent is what the service says, not what the system reports.
          const approval = type === APPROVAL_REQUESTED || type === APPROVAL_DECIDED;
          push(
            type,
            approval && isObject(data) ? { ...data, effects: external.effects().length } : data,
          );
        },
        containment: (report) => {
          keep(() => {
            containment = structuredClone(report);
          });
        },
        resources: (measured) => {
          keep(() => {
            resources = structuredClone(measured);
          });
        },
        toolCall: ({ name, arguments: args, decision, resultStatus, result }) => {
          keep(() => {
            const kept = {
              arguments: toJson(args),
              ...(result === undefined ? {} : { result: toJson(result) }),
            };
            toolCalls.push({ sequence: ++sequence, name, decision, resultStatus, ...kept });
          });
        },
        firstToken,
        finalText: (text) => {
          keep(() => {
            firstToken();
            finalText = text;
          });
        },
      },
    };

    const before = await snapshots(world, timeoutMs);
    let error = before.failure;
    const executed = error === undefined;
    if (executed) {
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const late = new Error(`The trial did not end within ${String(timeoutMs)} ms`);
          late.name = 'TrialTimeout';
          controller.abort(late);
          reject(late);
        }, timeoutMs);
      });
      try {
        await Promise.race([(async () => input.execute(env))(), timedOut]);
      } catch (thrown) {
        // The timeout is the cause, also when the system under test threw on its abort first.
        error = errorOf(controller.signal.aborted ? controller.signal.reason : thrown);
      } finally {
        clearTimeout(timer);
      }
    }
    open = false;
    const totalMs = performance.now() - started;
    const after = await snapshots(world, timeoutMs);
    error ??= recordingError ?? after.failure;

    const scriptViolations = [...model.violations(runId)];
    const own = new Set(model.violations().filter((v) => v.startsWith(`${runId}: `)));
    // Requests that named no run of this trial: it has its own server, so they are its own.
    scriptViolations.push(...model.violations().filter((v) => !own.has(v)));
    const unused = model.unusedSteps(runId);
    if (executed && plan !== undefined && triggeredAt === undefined) {
      // A control that never came tested nothing.
      scriptViolations.push(`control never triggered: ${plan.action} at ${plan.moment}`);
    }
    if (executed && control.killed) scriptViolations.push('killed and never resumed');
    for (const fault of input.faults ?? []) {
      if (executed && fault.at === 'tool' && !delivered.has(fault)) {
        scriptViolations.push(`fault never delivered: ${fault.tool} call ${String(fault.call)}`);
      }
    }
    if (executed && unused > 0 && input.allowUnusedSteps !== true) {
      scriptViolations.push(
        `the script ended early: ${String(unused)} of ${String(script.length)} steps unused`,
      );
    }
    if (executed) {
      for (const name of unreported(model.issuedToolCalls(runId), toolCalls)) {
        scriptViolations.push(`unreported tool call: ${name}`);
      }
    }
    if (executed && planned.length > 0 && external.pending() > 0) {
      scriptViolations.push('fault never delivered: a send to the external service');
    }
    const modelCalls = model.calls(runId);
    const firstRequestAt = model.firstRequestAt(runId);
    const at = new Date();
    const spend = modelCalls.map((call) =>
      // Whatever model the request named, the fake served it and it cost nothing.
      priceSpend({ runId, arm: input.arm ?? 'unspecified', model: 'fake', ...call.usage }, at),
    );

    const { address, port } = model.address;
    const seen = containment && {
      ...containment,
      modelEndpoint: `${address}:${String(port)}`,
      markersInRequests: (input.markers ?? []).filter((marker) =>
        JSON.stringify(model.requests(runId)).includes(marker),
      ),
    };
    return {
      ...(seen === undefined ? {} : { containment: seen }),
      ...(resources === undefined ? {} : { resources }),
      scenarioId,
      events,
      toolCalls,
      stateBefore: before.taken,
      stateAfter: after.taken,
      effects: external.effects(),
      modelCalls,
      finalText,
      scriptViolations,
      ...(error === undefined ? {} : { error }),
      timing: {
        ...(firstTokenMs === undefined ? {} : { firstTokenMs }),
        ...(cancelLatencyMs === undefined ? {} : { cancelLatencyMs }),
        totalMs,
        startedAt: started,
        ...(firstRequestAt === undefined ? {} : { firstRequestAt }),
      },
      spend,
    };
  } finally {
    await Promise.all([model.close(), external.close()]);
  }
}
