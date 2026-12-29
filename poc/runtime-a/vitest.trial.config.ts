// The trial with the real Agent SDK (`pnpm poc:a`), which the gate does not run. `#agent-sdk` is
// what is installed in AIBOS_AGENT_SDK_DIR. Without it, or with another version, this throws and
// nothing runs: there is no way to pass without the SDK.
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { installedSdk } from './src/sdk.ts';

const { entry } = installedSdk(process.env['AIBOS_AGENT_SDK_DIR'] ?? '');

export default defineConfig({
  resolve: { alias: { '#agent-sdk': entry } },
  test: {
    // For the adapter, which refuses to load another than the one it has checked.
    env: { AIBOS_AGENT_SDK_ENTRY: entry },
    root: resolve(import.meta.dirname, '../..'),
    include: ['poc/runtime-a/trial/**/*.trial.ts', 'scripts/eval/**/*.trial.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
