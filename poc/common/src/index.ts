// Throwaway proof-of-concept world (docs/research/PROOF_OF_CONCEPT_PLAN.md). Nothing outside
// `poc/` imports it; what survives it lives in packages/testing.
export { pocContext, roleProfiles, type PocUserKey, type RoleProfile } from './context.js';
export { type PocTables } from './tables.js';
export { createPocWorld, type PocWorld } from './world.js';
// The tool executor. `createExecutor` and its rules stay inside: they exist for the red controls.
export { PERMISSIONS, type Permission } from './tools/access.js';
export { TOOLS, type Tool } from './tools/definitions.js';
export type { CrashPoint, ExecutorOptions } from './tools/env.js';
export { createToolExecutor, type ToolExecutor } from './tools/executor.js';
export type { ApprovalApi, ExecutionResult, ProposalView, Recovered } from './tools/proposals.js';
