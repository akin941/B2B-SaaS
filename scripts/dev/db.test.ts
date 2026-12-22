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

function db(command: string, project: string) {
  const root = sandbox();
  const log = join(root, 'docker.log');
  writeFileSync(
    join(root, 'docker'),
    `#!/bin/sh\necho "$@" >>'${log}'\ncase "$*" in *" config") echo "name: ${project}" ;; esac\n`,
  );
  chmodSync(join(root, 'docker'), 0o755);
  writeFileSync(log, '');
  const result = spawnSync(join(root, 'scripts/dev/db'), [command], {
    env: { PATH: `${root}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  return { status: result.status, stderr: result.stderr, calls: readFileSync(log, 'utf8') };
}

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
  const names = ['postgres', 'app_owner', 'app_runtime', 'app_auth'];

  it('creates distinct private files once and keeps them afterwards', () => {
    const root = sandbox();
    const script = join(root, 'scripts/dev/gen-dev-secrets');
    const files = names.map((name) => join(root, 'infra/compose/.secrets', `${name}_password`));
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
