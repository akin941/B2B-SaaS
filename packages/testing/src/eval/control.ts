// What a scenario does to a run besides asking it something: faults by call number and one cancel or
// kill at a named moment. A moment is a place in the system under test, never a time: the system
// says when it is there, and a control whose moment never came fails the trial.
import type { ExternalEndpoint, ExternalFault } from './fake-external-service.ts';
import type { ModelFault, ModelScript, ModelStep } from './model-script.ts';

/**
 * - `before_effect`: the send of an external action is permitted and nothing has left.
 * - `after_effect_before_ack`: the service has done it and our record does not say so.
 * - `after_result_stored`: our record holds the result.
 * - `during_model_stream`: a part of a model response has arrived and it has not ended.
 * - `during_tool_call`: a tool call has started and has not answered.
 * - `while_waiting_for_approval`: a proposal is shown and nobody has decided.
 */
export const MOMENTS = [
  'before_effect',
  'after_effect_before_ack',
  'after_result_stored',
  'during_model_stream',
  'during_tool_call',
  'while_waiting_for_approval',
] as const;
export type Moment = (typeof MOMENTS)[number];

export interface ControlPlan {
  readonly action: 'cancel' | 'kill';
  readonly moment: Moment;
  /** Which arrival at the moment, from 1. Default 1. */
  readonly occurrence?: number;
}

export type FaultPlan =
  /** The `call`th model request of the run gets this instead of its step, which the next gets. */
  | { readonly at: 'model'; readonly call: number; readonly fault: ModelFault }
  /** The `call`th call of `tool` answers this error and does nothing. */
  | {
      readonly at: 'tool';
      readonly tool: string;
      readonly call: number;
      /** An error, or an answer that the effect may or may not have happened. */
      readonly fault: { readonly retryable: boolean } | { readonly outcome: 'unknown' };
    }
  /** The `call`th send to the endpoint meets this. */
  | {
      readonly at: 'external';
      readonly endpoint: ExternalEndpoint;
      readonly call: number;
      readonly fault: ExternalFault;
    };

export type ToolFault =
  | { readonly status: 'error'; readonly message: string; readonly retryable: boolean }
  | { readonly status: 'outcome_unknown'; readonly retryable?: undefined };

/** The functions of the system under test that a kill uses. */
export interface KillSwitch {
  /** Ends the process of the run: it may throw, to unwind the caller, or signal a child. */
  kill(): void | Promise<void>;
  /** A new process, the same run id and nothing but the stored record. */
  resume(): Promise<void>;
}

/** The harness's approval step; the harness adds to each how many effects had happened. */
export const APPROVAL_REQUESTED = 'approval.requested';
export const APPROVAL_DECIDED = 'approval.decided';

export const TRIGGERED_EVENT = 'control.triggered';
export const RESUMED_EVENT = 'control.resumed';

/** The script with the model faults put in, each at its request number. */
export function withModelFaults(script: ModelScript, faults: readonly FaultPlan[]): ModelScript {
  const steps: ModelStep[] = [...script];
  const model = faults.flatMap((f) => (f.at === 'model' ? [f] : []));
  for (const { call, fault } of model.sort((a, b) => a.call - b.call)) {
    if (!Number.isInteger(call) || call < 1 || call > steps.length + 1) {
      throw new Error(`A model fault at request ${String(call)} is outside the script`);
    }
    // The expectation of the step that is pushed back holds for the faulted request as well.
    steps.splice(call - 1, 0, { reply: fault });
  }
  return steps;
}
