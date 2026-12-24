/**
 * The resolved Compose definition. `docker compose config` only reads files: no daemon, no
 * database. A build that reads a path outside the repository needs an entitlement that `docker
 * compose build` does not have everywhere, so without options there must be none.
 */
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repository = resolve(import.meta.dirname, '../..');
const compose = join(repository, 'infra/compose/compose.dev.yml');

const inMemory = join(repository, 'infra/compose/compose.ci.yml');

interface Config {
  services: Record<
    string,
    {
      build?: { context: string; secrets?: { source: string }[] };
      volumes?: { type: string; source?: string }[];
    }
  >;
  secrets: Record<string, { file: string }>;
  volumes: Record<string, { driver?: string; driver_opts?: Record<string, string> }>;
}

function config(caFile?: string, ...overrides: string[]): Config {
  const env = { ...process.env };
  delete env['AIBOS_BUILD_CA_FILE'];
  if (caFile !== undefined) env['AIBOS_BUILD_CA_FILE'] = caFile;
  // Not the developer's infra/compose/.env either.
  const files = [compose, ...overrides].flatMap((file) => ['-f', file]);
  const args = ['compose', '--env-file', '/dev/null', ...files, 'config', '--format', 'json'];
  const { status, stdout, stderr } = spawnSync('docker', args, { env, encoding: 'utf8' });
  expect(status, stderr).toBe(0);
  return JSON.parse(stdout) as Config;
}

/** Everything on this machine the definition reads or mounts. */
function hostPaths({ services, secrets }: Config): string[] {
  return [
    ...Object.values(secrets).map((secret) => secret.file),
    ...Object.values(services).flatMap(({ build, volumes = [] }) => [
      ...(build ? [build.context] : []),
      ...volumes.flatMap((v) => (v.type === 'bind' && v.source !== undefined ? [v.source] : [])),
    ]),
  ];
}

const outside = (path: string) => {
  const from = relative(repository, path);
  return from.startsWith('..') || isAbsolute(from);
};

// `docker compose config` can take several seconds on a cold CI runner.
const COMPOSE_TIMEOUT_MS = 60_000;

describe('compose.dev.yml', { timeout: COMPOSE_TIMEOUT_MS }, () => {
  it('reads nothing outside the repository without AIBOS_BUILD_CA_FILE', () => {
    const resolved = config();
    expect(hostPaths(resolved).filter(outside)).toEqual([]);
    // The default stands for "no extra CA": the Dockerfile ignores an empty file.
    const placeholder = resolved.secrets['build_extra_ca']?.file ?? '';
    expect(statSync(placeholder)).toMatchObject({ size: 0 });
    const tracked = spawnSync('git', [
      '-C',
      repository,
      'ls-files',
      '--error-unmatch',
      placeholder,
    ]);
    expect(tracked.status).toBe(0);
  });

  it('treats an empty value like an unset one', () => {
    expect(hostPaths(config('')).filter(outside)).toEqual([]);
  });

  it('gives the pooler build the file AIBOS_BUILD_CA_FILE names', () => {
    const resolved = config('/somewhere/else/ca-bundle.crt');
    expect(resolved.secrets['build_extra_ca']?.file).toBe('/somewhere/else/ca-bundle.crt');
    expect(resolved.services['pooler']?.build?.secrets).toEqual([{ source: 'build_extra_ca' }]);
  });
});

describe('compose.ci.yml', { timeout: COMPOSE_TIMEOUT_MS }, () => {
  it('puts the data directory in memory and changes nothing else', () => {
    const developer = config();
    const ci = config(undefined, inMemory);
    expect(developer.volumes['pgdata']?.driver_opts).toBeUndefined();
    expect(ci.volumes['pgdata']).toMatchObject({
      driver: 'local',
      driver_opts: { type: 'tmpfs', device: 'tmpfs', o: 'size=4g' },
    });
    // Services, secrets, settings of the server: all as for a developer.
    expect({ ...ci, volumes: developer.volumes }).toEqual(developer);
  });
});
