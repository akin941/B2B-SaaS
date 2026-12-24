/**
 * `pnpm demo:a1` changes a database, so it refuses every one that is not local. Each refusal comes
 * before anything is opened: no database and no Docker is needed here.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const demo = (env: Record<string, string>) =>
  spawnSync(process.execPath, [resolve(import.meta.dirname, 'demo-a1.ts')], {
    // No PATH: a step that got as far as Docker would fail with another message.
    env: { PATH: '', COMPOSE_PROJECT_NAME: 'aibos-guard-ci', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });

describe('demo:a1', () => {
  it.each([
    ['a host that is not loopback', { AIBOS_DB_HOST: '192.0.2.10' }, /yalnız loopback/],
    ['a project not named -dev or -ci', { COMPOSE_PROJECT_NAME: 'aibos' }, /-dev veya -ci/],
    ['a Docker daemon elsewhere', { DOCKER_HOST: 'tcp://192.0.2.10:2375' }, /DOCKER_HOST/],
  ] as const)('refuses %s', (_, env, message) => {
    const { status, stderr } = demo(env);
    expect(status).toBe(1);
    expect(stderr).toMatch(message);
  });
});
