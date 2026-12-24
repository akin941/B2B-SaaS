/**
 * `pnpm demo:a1` changes a database, so it refuses every one that is not local. Each refusal comes
 * before anything is opened: no database and no Docker is needed here.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const demo = (env: Record<string, string>) =>
  spawnSync(process.execPath, [resolve(import.meta.dirname, 'demo-a1.ts')], {
    // No PATH: a step that got as far as Docker would fail with another message.
    env: { PATH: '', COMPOSE_PROJECT_NAME: 'aibos-guard-ci', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });

/** A `docker` of the test's own on the PATH: its current context points at `endpoint`. */
const directories: string[] = [];
function fakeDocker(endpoint: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'demo-docker-'));
  directories.push(directory);
  // Answers `context inspect`, and fails at everything else, as with no container running.
  const script = `#!/bin/sh\n[ "$1" = context ] && echo ${endpoint} && exit 0\nexit 1\n`;
  writeFileSync(join(directory, 'docker'), script, { mode: 0o755 });
  return directory;
}
let remote = '';
let stopped = '';
beforeAll(() => {
  remote = fakeDocker('tcp://192.0.2.10:2375');
  stopped = fakeDocker('unix:///var/run/docker.sock');
});
afterAll(() => {
  for (const directory of directories) {
    unlinkSync(join(directory, 'docker'));
    rmdirSync(directory);
  }
});

describe('demo:a1', () => {
  it.each<[string, () => Record<string, string>, RegExp]>([
    ['a host that is not loopback', () => ({ AIBOS_DB_HOST: '192.0.2.10' }), /yalnız loopback/],
    ['a project not named -dev or -ci', () => ({ COMPOSE_PROJECT_NAME: 'aibos' }), /-dev veya -ci/],
    ['a Docker daemon elsewhere', () => ({ DOCKER_HOST: 'tcp://192.0.2.10:2375' }), /DOCKER_HOST/],
    ['a named Docker context', () => ({ DOCKER_CONTEXT: 'remote' }), /DOCKER_CONTEXT/],
    [
      'a current Docker context elsewhere',
      () => ({ PATH: remote }),
      /context yerel bir soket değil/,
    ],
    ['to go on without a running database', () => ({ PATH: stopped }), /önce pnpm db:up/],
  ])('refuses %s', (_, env, message) => {
    const { status, stderr } = demo(env());
    expect(status).toBe(1);
    expect(stderr).toMatch(message);
  });
});
