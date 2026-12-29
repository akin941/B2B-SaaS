// The Agent SDK stays out of the repository (ADR-0027), and the adapter takes no other version of
// it than the one it is written for. Without the SDK.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createARuntime, installedSdk, SDK_NAME, SDK_VERSION } from '../src/index.ts';
import { loadSdk } from '../src/sdk.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const PROGRAM = `${SDK_NAME}-linux-x64`;

/** A directory that says to hold these packages, by name and by what their manifest says. */
function installation(...packages: [place: string, manifest: object][]): string {
  const directory = mkdtempSync(join(tmpdir(), 'aibos-sdk-'));
  for (const [place, manifest] of packages) {
    const file = join(directory, 'node_modules', place, 'package.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(manifest));
  }
  return directory;
}
const as = (name: string, version = SDK_VERSION): [string, object] => [name, { name, version }];

describe('the installation, without the Agent SDK', () => {
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

  it('is taken when both packages have the version and the content they should', () => {
    const directory = installation(as(SDK_NAME), as(PROGRAM));
    const entry = join(directory, 'node_modules', SDK_NAME, 'sdk.mjs');
    const program = join(directory, 'node_modules', PROGRAM, 'claude');
    writeFileSync(entry, 'the library');
    writeFileSync(program, 'the program');
    const files = { entry: sha256('the library'), program: sha256('the program') };
    expect(() => installedSdk(directory, { ...files, program: sha256('another') })).toThrow(
      `${program} is not the file that was installed`,
    );
    expect(installedSdk(directory, files)).toEqual({ entry, program });
  });

  it('is refused when a file was changed after it was installed', () => {
    const directory = installation(as(SDK_NAME), as(PROGRAM));
    expect(() => installedSdk(directory)).toThrow('sdk.mjs is missing');
    const entry = join(directory, 'node_modules', SDK_NAME, 'sdk.mjs');
    writeFileSync(entry, 'export const query = () => undefined;');
    expect(() => installedSdk(directory)).toThrow(`${entry} is not the file that was installed`);
  });

  it('is not loaded, nor run, from another place than the one that was checked', async () => {
    let ran = false;
    vi.doMock('#agent-sdk', () => {
      ran = true;
      return { query: vi.fn(), createSdkMcpServer: vi.fn() };
    });
    try {
      vi.stubEnv('AIBOS_AGENT_SDK_ENTRY', '/another/sdk.mjs');
      await expect(loadSdk('/checked/sdk.mjs')).rejects.toThrow('is not the one that was checked');
      expect(ran).toBe(false);
      vi.stubEnv('AIBOS_AGENT_SDK_ENTRY', '/checked/sdk.mjs');
      await loadSdk('/checked/sdk.mjs');
      expect(ran).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock('#agent-sdk');
    }
  });

  it.each<[string, () => string, string]>([
    ['no directory', () => '', 'no directory of the Agent SDK is given'],
    ['an empty one', () => installation(), `${SDK_NAME} is missing`],
    ['one without the program', () => installation(as(SDK_NAME)), `${PROGRAM} is missing`],
    [
      'another version',
      () => installation(as(SDK_NAME, '0.3.357'), as(PROGRAM)),
      `${SDK_NAME} is 0.3.357, and this adapter is written for ${SDK_VERSION}`,
    ],
    [
      'another version of the program',
      () => installation(as(SDK_NAME), as(PROGRAM, '0.3.357')),
      `${PROGRAM} is 0.3.357`,
    ],
    [
      'another package under its name',
      () => installation([SDK_NAME, { name: 'other', version: SDK_VERSION }], as(PROGRAM)),
      'holds another package',
    ],
  ])('is refused at once for %s', (_, directory, message) => {
    const options = {
      sdkDirectory: directory(),
      baseUrl: 'http://127.0.0.1:1',
      apiKey: () => 'x',
      models: {},
      prices: {},
    };
    expect(() => createARuntime(options)).toThrow(message);
  });
});

/** What a source, a manifest or a lockfile takes from the scope of the SDK. */
const taken = (text: string): string[] =>
  [
    // An import in any form, a key of a manifest, a line of the lockfile.
    ...text.matchAll(/(?:from|import|require)\s*\(?\s*['"](@anthropic-ai\/[^'"]+)['"]/g),
    ...text.matchAll(/^\s*['"]?(@anthropic-ai\/[^'":\s]+)['"]?:/gm),
  ].map((match) => match[1] ?? '');

describe('the repository, without the Agent SDK', () => {
  it('has it in no manifest, not in the lockfile and in no import', () => {
    const files = ['apps', 'packages', 'modules', 'poc']
      .flatMap((top) =>
        readdirSync(join(ROOT, top), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${top}/${entry.name}/package.json`),
      )
      .concat('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml');
    const sources = readdirSync(join(ROOT, 'poc/runtime-a'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.includes('node_modules'))
      .map((name) => `poc/runtime-a/${name}`);
    expect(sources.length).toBeGreaterThan(8);
    const all = [...files, ...sources].filter((file) => file !== 'poc/runtime-a/test/sdk.test.ts');
    expect(all.flatMap((file) => taken(readFileSync(join(ROOT, file), 'utf8')))).toEqual([]);
  });

  it('is red on each way to take it', () => {
    expect(
      taken(
        [
          "import { query } from '@anthropic-ai/claude-agent-sdk';",
          "await import('@anthropic-ai/claude-agent-sdk');",
          '    "@anthropic-ai/claude-agent-sdk": "0.3.358",',
          "  '@anthropic-ai/claude-agent-sdk@0.3.358':",
        ].join('\n'),
      ),
    ).toHaveLength(4);
  });
});
