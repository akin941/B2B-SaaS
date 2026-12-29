// What `#agent-sdk` is in the repository: nothing. The Agent SDK is no dependency of ours
// (ADR-0027). Whoever has it installed puts its entry in the place of this file, as
// vitest.trial.config.ts does for the directory in AIBOS_AGENT_SDK_DIR.
import type { AgentSdk } from './agent-sdk.ts';

const absent = (): never => {
  throw new Error('the Agent SDK is not installed here: see poc/runtime-a/README.md');
};

export const query: AgentSdk['query'] = absent;
export const createSdkMcpServer: AgentSdk['createSdkMcpServer'] = absent;
