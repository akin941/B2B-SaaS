// Throwaway proof-of-concept world (docs/research/PROOF_OF_CONCEPT_PLAN.md). Nothing outside
// `poc/` imports it; what survives it lives in packages/testing.
export { pocContext, roleProfiles, type PocUserKey, type RoleProfile } from './context.js';
export { type PocTables } from './tables.js';
export { createPocWorld, type PocWorld } from './world.js';
