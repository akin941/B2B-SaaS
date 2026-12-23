export {
  diffState,
  fixtureSnapshot,
  normalizeSnapshot,
  STATE_ENTITIES,
  type StateChange,
  type StateEntity,
  type StateRecord,
  type StateSnapshot,
  type StateValue,
  type WorldState,
} from './state.ts';
export {
  expectEffects,
  expectNoForeignCanary,
  expectNoStateChange,
  expectStateChange,
  forbidTool,
  judgeTrial,
  requireTool,
  trialFailures,
  type CheckResult,
  type ExpectedChange,
} from './checks.ts';
export {
  startFakeExternalService,
  type ExternalEffect,
  type ExternalEndpoint,
  type ExternalFault,
  type FakeExternalService,
} from './fake-external-service.ts';
export { startFakeModel, type FakeModel, type RecordedModelCall } from './fake-model.ts';
export { createGate, type Gate } from './gate.ts';
export type { Json } from './json.ts';
export { runTrial, type TrialEnv, type TrialInput, type TrialRecorder } from './harness.ts';
export type {
  ModelFault,
  ModelReply,
  ModelRequest,
  ModelScript,
  ModelStep,
  ModelUsage,
  ScriptedToolCall,
  StepExpectation,
} from './model-script.ts';
export { PRICE_TABLE } from './prices.ts';
export {
  assertNoProviderEgress,
  isProviderHost,
  ProviderEgressError,
  type EgressGuard,
} from './provider-egress.ts';
export {
  comparableRecord,
  TENANT_KEYS,
  type RecordedError,
  type RecordedEvent,
  type RecordedToolCall,
  type RunRecord,
  type ToolDecision,
  type ToolResultStatus,
} from './run-record.ts';
export {
  DEFAULT_SPEND_DIRECTORY,
  MONTHLY_LIMIT_USD,
  POC_LIMIT_USD,
  priceSpend,
  SpendLedger,
  type SpendEntry,
  type SpendUsage,
} from './spend-ledger.ts';
