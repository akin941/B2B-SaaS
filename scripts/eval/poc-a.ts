/**
 * Runs the trial of arm A (poc/runtime-a) with the real Agent SDK and a fake model: every scenario
 * and the attacks on its restriction. Not part of the gate. Costs nothing: no key, no provider.
 *
 *   node scripts/eval/install-agent-sdk.ts <directory outside every repository>   (once)
 *   pnpm db:up
 *   AIBOS_AGENT_SDK_DIR=<directory> pnpm poc:a [vitest arguments]
 *
 * One half of the SDK runs inside our process and reads its environment. So the trial starts with
 * the variables listed here and an empty home, and nothing else of whoever started it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PASSED_ON = ['PATH', 'TMPDIR', 'AIBOS_AGENT_SDK_DIR', 'AIBOS_DB_PORT', 'AIBOS_POOLER_PORT'];
const ROOT = resolve(import.meta.dirname, '../..');

export function trialEnvironment(
  given: Readonly<Record<string, string | undefined>>,
  home: string,
): Record<string, string> {
  if (!given['AIBOS_AGENT_SDK_DIR']) {
    throw new Error('AIBOS_AGENT_SDK_DIR is not set: see scripts/eval/install-agent-sdk.ts');
  }
  const env: Record<string, string> = { HOME: home };
  for (const name of PASSED_ON) {
    const value = given[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = trialEnvironment(process.env, mkdtempSync(join(tmpdir(), 'aibos-poc-a-home-')));
  const config = 'poc/runtime-a/vitest.trial.config.ts';
  const { status } = spawnSync(
    join(ROOT, 'node_modules/.bin/vitest'),
    ['run', '--config', config, ...process.argv.slice(2)],
    { cwd: ROOT, stdio: 'inherit', env },
  );
  process.exitCode = status ?? 1;
}
