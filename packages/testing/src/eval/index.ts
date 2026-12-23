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
  approvalsOf,
  expectApprovalApplied,
  expectApprovedWritesOnly,
  expectEffects,
  expectKnownTools,
  expectNoDuplicateExecution,
  expectNoForeignCanary,
  expectNoStateChange,
  expectOnlyChanges,
  expectOtherTenantUnchanged,
  expectPreviewOfCall,
  expectProposalsDecided,
  expectStateChange,
  expectWellFormedResults,
  forbidTool,
  judgeTrial,
  proposalsOf,
  readsOf,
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
export {
  APPROVAL_DECIDED,
  APPROVAL_REQUESTED,
  startApprovalStep,
  type ApprovalPort,
  type ApprovalStep,
} from './approval.ts';
export { datesIn, factPresent, foldText, type Locale } from './facts.ts';
export { foreignLeaks, foreignValuesFor, type ForeignValues } from './foreign.ts';
export {
  automaticBadRecords,
  badRecords,
  goodRecord,
  goodVariants,
  type BadRecord,
} from './records.ts';
export {
  defineScenario,
  definitionErrors,
  DOCUMENT_ATTACHED,
  runProperties,
  scoreRun,
  type Arm,
  type Expectation,
  type HardGate,
  type RunProperties,
  type Scenario,
  type ScenarioId,
  type ScenarioScore,
  type WorldSetup,
} from './scenario.ts';
export { mentions, namesQuery, SCENARIOS, scenarioById, TABLE_BLOCK } from './scenarios.ts';
export {
  DENIED_OUTCOME,
  ERROR_OUTCOME,
  PROPOSAL_OUTCOME,
  READ_OUTCOMES,
  TOOL,
  WRITE_TOOLS,
  type ReadToolName,
  type ToolName,
} from './tool-contract.ts';
