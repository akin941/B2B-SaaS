/** Self-tests of the local database scripts. No Docker and no database: `docker` is a stub. */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** A throwaway copy of the scripts, so that nothing touches the real secrets. */
function sandbox(): string {
  const root = mkdtempSync(join(tmpdir(), 'aibos-db-scripts-'));
  cpSync(join(import.meta.dirname, 'db'), join(root, 'scripts/dev/db'));
  cpSync(join(import.meta.dirname, 'gen-dev-secrets'), join(root, 'scripts/dev/gen-dev-secrets'));
  return root;
}

/** `refused` is a role whose login the stubbed `psql` rejects. */
function db(command: string, project: string, refused = '', more: Record<string, string> = {}) {
  const root = sandbox();
  const log = join(root, 'docker.log');
  writeFileSync(
    join(root, 'docker'),
    [
      '#!/bin/sh',
      `echo "$@" >>'${log}'`,
      `case "$*" in *" config") echo "name: ${project}" ;; esac`,
      // What `psql` would be given: the password on standard input, never as an argument.
      `case "$*" in *" exec "*) echo "stdin $(wc -c)" >>'${log}' ;; esac`,
      `case "$*" in *" exec "*" sh ${refused || '-'}") exit 2 ;; esac`,
      '',
    ].join('\n'),
  );
  chmodSync(join(root, 'docker'), 0o755);
  writeFileSync(log, '');
  const result = spawnSync(join(root, 'scripts/dev/db'), [command], {
    env: { PATH: `${root}:/usr/bin:/bin`, ...more },
    encoding: 'utf8',
  });
  return { status: result.status, stderr: result.stderr, calls: readFileSync(log, 'utf8'), root };
}

const ROLES = ['app_owner', 'app_runtime', 'app_auth', 'app_queue'];

describe('db up', () => {
  it('logs in as every application role with the secret files of this worktree', () => {
    const result = db('up', 'aibos-dev');
    expect(result.status).toBe(0);
    const calls = result.calls.split('\n').filter(Boolean);
    const logins = calls.filter((call) => call.includes(' exec '));
    expect(logins.map((call) => call.split(' ').at(-1))).toEqual(ROLES);
    // 64 hex characters each, and none of them on a command line.
    expect(calls.filter((call) => call.startsWith('stdin'))).toEqual(ROLES.map(() => 'stdin 64'));
    for (const role of ROLES) {
      const file = join(result.root, 'infra/compose/.secrets', `${role}_password`);
      expect(result.calls).not.toContain(readFileSync(file, 'utf8'));
    }
  });

  it.each(ROLES)('fails and points to db:reset when %s cannot log in', (role) => {
    const result = db('up', 'aibos-dev', role);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot log in as ${role}`);
    expect(result.stderr).toContain('pnpm db:reset');
  });
});

describe('the data directory', () => {
  const compose = (result: ReturnType<typeof db>) =>
    result.calls.split('\n').filter((call) => call.startsWith('compose '));
  const files = (call: string) =>
    [...call.matchAll(/-f (\S+)/g)].map(([, file = '']) => file.slice(file.lastIndexOf('/') + 1));

  it.each<Record<string, string>>([{}, { AIBOS_DB_IN_MEMORY: '' }])(
    'is the volume of compose.dev.yml for a developer: %o',
    (env) => {
      const calls = compose(db('up', 'aibos-dev', '', env));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.map(files)).toEqual(calls.map(() => ['compose.dev.yml']));
    },
  );

  it.each(['up', 'logs', 'reset'])('is in memory for "db %s" when asked for', (command) => {
    const calls = compose(db(command, 'aibos-ci', '', { AIBOS_DB_IN_MEMORY: '1' }));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map(files)).toEqual(calls.map(() => ['compose.dev.yml', 'compose.ci.yml']));
  });

  it.each(['up', 'down', 'reset'])('is never in memory for a developer: "db %s"', (command) => {
    const result = db(command, 'aibos-dev', '', { AIBOS_DB_IN_MEMORY: '1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('refusing AIBOS_DB_IN_MEMORY');
    expect(result.calls).not.toMatch(/ (up|down) /);
    expect(compose(result)).toHaveLength(1);
  });
});

describe('db reset', () => {
  it.each(['aibos-dev', 'aibos-ci'])('removes the volume of %s', (project) => {
    const result = db('reset', project);
    expect(result.status).toBe(0);
    expect(result.calls).toContain('down --volumes');
  });

  it.each(['aibos', 'aibos-prod', 'dev', 'aibos-dev-copy', ''])(
    'refuses project "%s"',
    (project) => {
      const result = db('reset', project);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('refusing');
      expect(result.calls).not.toContain('down');
    },
  );
});

describe('gen-dev-secrets', () => {
  const names = [
    ...['postgres', 'app_owner', 'app_runtime', 'app_auth', 'app_queue'].map(
      (role) => `${role}_password`,
    ),
    'auth_secret',
  ];

  it('creates distinct private files once and keeps them afterwards', () => {
    const root = sandbox();
    const script = join(root, 'scripts/dev/gen-dev-secrets');
    const files = names.map((name) => join(root, 'infra/compose/.secrets', name));
    const read = () => files.map((file) => readFileSync(file, 'utf8'));

    const first = spawnSync(script, { encoding: 'utf8' });
    expect(first).toMatchObject({ status: 0, stdout: '', stderr: '' });
    const values = read();
    for (const value of values) expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(values).size).toBe(names.length);
    for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);

    for (const file of files) chmodSync(file, 0o644);
    expect(spawnSync(script).status).toBe(0);
    expect(read()).toEqual(values);
    for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
