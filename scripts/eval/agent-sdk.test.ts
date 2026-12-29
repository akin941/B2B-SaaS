// The installation of the Agent SDK for the trial of arm A, without the SDK and without a network.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { install, PACKAGES, type Pinned } from './install-agent-sdk.ts';
import { trialEnvironment } from './poc-a.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const fresh = () => mkdtempSync(join(tmpdir(), 'aibos-sdk-test-'));

/** An archive as the registry has it, of a package that marks its directory if a script runs. */
function archive(name: string, version: string): Buffer {
  const directory = fresh();
  mkdirSync(join(directory, 'package'));
  const scripts = { preinstall: 'touch ran', install: 'touch ran', postinstall: 'touch ran' };
  writeFileSync(
    join(directory, 'package/package.json'),
    JSON.stringify({ name, version, scripts }),
  );
  const tar = spawnSync('tar', ['-czf', '-', '-C', directory, 'package']);
  return tar.stdout;
}

const NOW = Date.parse('2026-12-29T00:00:00Z');
const pinned = (more: Partial<Pinned> = {}, of = archive('@x/one', '1.0.0')): Pinned => ({
  name: '@x/one',
  version: '1.0.0',
  integrity: `sha512-${createHash('sha512').update(of).digest('base64')}`,
  licence: 'MIT',
  published: '2026-12-20T00:00:00Z',
  unpackedBytes: 1,
  ...more,
});

describe('installing the Agent SDK', () => {
  it('unpacks what has the recorded hash, and runs no script of it', async () => {
    const directory = fresh();
    const content = archive('@x/one', '1.0.0');
    const asked: string[] = [];
    await install(directory, [pinned({}, content)], {
      now: NOW,
      fetchArchive: (url) => {
        asked.push(url);
        return Promise.resolve(content);
      },
    });
    expect(asked).toEqual(['https://registry.npmjs.org/@x/one/-/one-1.0.0.tgz']);
    const place = join(directory, 'node_modules/@x/one');
    expect(readFileSync(join(place, 'package.json'), 'utf8')).toContain('"version":"1.0.0"');
    expect(existsSync(join(place, 'ran'))).toBe(false);
  });

  it('refuses another content, and leaves nothing of it', async () => {
    const directory = fresh();
    const fetchArchive = () => Promise.resolve(archive('@x/one', '1.0.1'));
    await expect(install(directory, [pinned()], { now: NOW, fetchArchive })).rejects.toThrow(
      'integrity mismatch for @x/one@1.0.0',
    );
    expect(existsSync(join(directory, 'node_modules'))).toBe(false);
  });

  it('refuses an archive that holds another version than its name says', async () => {
    const content = archive('@x/one', '2.0.0');
    const fetchArchive = () => Promise.resolve(content);
    await expect(
      install(fresh(), [pinned({}, content)], { now: NOW, fetchArchive }),
    ).rejects.toThrow('holds something else');
  });

  it.each(['2026-12-26T00:00:01Z', 'no date'])('refuses a version published at %s', async (at) => {
    const fetchArchive = () => Promise.reject(new Error('was asked for'));
    await expect(
      install(fresh(), [pinned({ published: at })], { now: NOW, fetchArchive }),
    ).rejects.toThrow('less than 3 days ago');
  });

  it('refuses a directory in a repository, also by a link, and one that is not empty', async () => {
    const link = join(fresh(), 'link');
    symlinkSync(ROOT, link);
    for (const directory of [join(ROOT, 'poc/sdk'), join(link, 'poc/sdk')]) {
      await expect(install(directory, [])).rejects.toThrow('may not be installed in a repository');
    }
    const used = fresh();
    writeFileSync(join(used, 'x'), '');
    await expect(install(used, [])).rejects.toThrow('not empty');
  });

  it('pins every package by version, hash and date, old enough when it was recorded', () => {
    expect(PACKAGES.map(({ name }) => name)).toEqual([
      '@anthropic-ai/claude-agent-sdk',
      '@anthropic-ai/claude-agent-sdk-linux-x64',
      '@anthropic-ai/sdk',
      '@modelcontextprotocol/sdk',
      'zod',
    ]);
    for (const { version, integrity, published } of PACKAGES) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
      expect(Date.parse(published)).toBeLessThan(NOW - 3 * 24 * 60 * 60 * 1000);
    }
    // The adapter asks for the version that is installed here.
    const adapter = readFileSync(join(ROOT, 'poc/runtime-a/src/sdk.ts'), 'utf8');
    expect(adapter).toContain(`SDK_VERSION = '${PACKAGES[0]?.version ?? ''}'`);
  });
});

describe('the trial command', () => {
  it('passes on its own variables and none of ours', () => {
    const given = { PATH: '/bin', HOME: '/ours', AIBOS_AGENT_SDK_DIR: '/sdk', SOME_TOKEN: 'x' };
    expect(trialEnvironment(given, '/empty')).toEqual({
      PATH: '/bin',
      AIBOS_AGENT_SDK_DIR: '/sdk',
      HOME: '/empty',
    });
  });

  it('fails without the SDK, and with a directory that does not hold it', () => {
    const command = join(ROOT, 'scripts/eval/poc-a.ts');
    const run = (more: Record<string, string>) =>
      spawnSync(process.execPath, [command], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', ...more },
      });
    const unset = run({});
    expect(unset.status).not.toBe(0);
    expect(unset.stderr).toContain('AIBOS_AGENT_SDK_DIR is not set');
    const directory = fresh();
    const empty = run({ AIBOS_AGENT_SDK_DIR: directory });
    expect(empty.status).not.toBe(0);
    expect(empty.stdout + empty.stderr).toContain(`the Agent SDK is not in ${directory}`);
  });
});
