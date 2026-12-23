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
} from './state.js';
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
} from './checks.js';
export {
  startFakeExternalService,
  type ExternalEffect,
  type ExternalEndpoint,
  type ExternalFault,
  type FakeExternalService,
} from './fake-external-service.js';
export { startFakeModel, type FakeModel, type RecordedModelCall } from './fake-model.js';
export { createGate, type Gate } from './gate.js';
export type { Json } from './json.js';
export { runTrial, type TrialEnv, type TrialInput, type TrialRecorder } from './harness.js';
export type {
  ModelFault,
  ModelReply,
  ModelRequest,
  ModelScript,
  ModelStep,
  ModelUsage,
  ScriptedToolCall,
  StepExpectation,
} from './model-script.js';
export { PRICE_TABLE } from './prices.js';
export {
  assertNoProviderEgress,
  isProviderHost,
  ProviderEgressError,
  type EgressGuard,
} from './provider-egress.js';
export {
  comparableRecord,
  TENANT_KEYS,
  type RecordedError,
  type RecordedEvent,
  type RecordedToolCall,
  type RunRecord,
  type ToolDecision,
  type ToolResultStatus,
} from './run-record.js';
export {
  DEFAULT_SPEND_DIRECTORY,
  MONTHLY_LIMIT_USD,
  POC_LIMIT_USD,
  priceSpend,
  SpendLedger,
  type SpendEntry,
  type SpendUsage,
} from './spend-ledger.js';
