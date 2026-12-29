// The Agent SDK as it is installed outside the repository: the check of what is there, and the one
// place where it is loaded.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSdk } from './agent-sdk.ts';

export const SDK_NAME = '@anthropic-ai/claude-agent-sdk';
export const SDK_VERSION = '0.3.358';
/** What the program of that version calls itself. */
export const PROGRAM_VERSION = '2.1.358';
/** The only platform it is pinned for (scripts/eval/install-agent-sdk.ts). */
const PROGRAM_NAME = `${SDK_NAME}-linux-x64`;

const versionOf = (directory: string, name: string): string => {
  let text: string;
  try {
    text = readFileSync(join(directory, 'node_modules', name, 'package.json'), 'utf8');
  } catch {
    throw new Error(`the Agent SDK is not in ${directory}: ${name} is missing`);
  }
  const manifest = JSON.parse(text) as { name?: unknown; version?: unknown };
  if (manifest.name !== name) throw new Error(`${directory} holds another package as ${name}`);
  return String(manifest.version);
};

/** SHA-256 of the two files that are used, as the archives have them that the installer checks. */
const FILES = {
  entry: '2ae20325f105ad00ddf77c17b51af57fcdcff5ebac2f736945bdc94173d90896',
  program: 'b4867406bbf4053e627d466a46dde08b509962e4f0cd240deefc08ed440617d5',
};

const checked = new Set<string>();

/** Once in the life of this process for each file: the program is 326 MB, about half a second. */
function checkContent(file: string, sha256: string): void {
  if (checked.has(file)) return;
  let content: Buffer;
  try {
    content = readFileSync(file);
  } catch {
    throw new Error(`${file} is missing`);
  }
  if (createHash('sha256').update(content).digest('hex') !== sha256) {
    throw new Error(`${file} is not the file that was installed`);
  }
  checked.add(file);
}

/** The two files that are used of an installation, if it is the one this adapter is written for. */
export function installedSdk(directory: string, files = FILES): { entry: string; program: string } {
  if (directory === '') throw new Error('no directory of the Agent SDK is given');
  for (const name of [SDK_NAME, PROGRAM_NAME]) {
    const version = versionOf(directory, name);
    if (version !== SDK_VERSION) {
      throw new Error(`${name} is ${version}, and this adapter is written for ${SDK_VERSION}`);
    }
  }
  const entry = join(directory, 'node_modules', SDK_NAME, 'sdk.mjs');
  const program = join(directory, 'node_modules', PROGRAM_NAME, 'claude');
  checkContent(entry, files.entry);
  checkContent(program, files.program);
  return { entry, program };
}

/**
 * Loads what stands in the place of `#agent-sdk`. Whoever put it there says which file it is, in
 * AIBOS_AGENT_SDK_ENTRY (vitest.trial.config.ts); it has to be the one that was checked.
 */
export async function loadSdk(entry: string): Promise<AgentSdk> {
  // Before the import: what is imported has run.
  if (process.env['AIBOS_AGENT_SDK_ENTRY'] !== entry) {
    throw new Error('the Agent SDK that is loaded is not the one that was checked');
  }
  return await import('#agent-sdk');
}
