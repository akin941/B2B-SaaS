/** Runs the real db-integration.sh with a stubbed gate and database script. No Docker. */
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ci, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'db-integration-'));
mkdirSync(join(scratch, 'scripts/ci'), { recursive: true });
mkdirSync(join(scratch, 'scripts/dev'), { recursive: true });
cpSync(join(ci, 'db-integration.sh'), join(scratch, 'scripts/ci/db-integration.sh'));
const stubs = {
  'scripts/ci/gate.sh':
    'echo "gate $*" >>calls\necho "${AIBOS_DB_IN_MEMORY:-}" >>memory\nexit "${GATE_EXIT:-0}"\n',
  'scripts/dev/db':
    'echo "db $*" >>calls\necho "${AIBOS_DB_IN_MEMORY:-}" >>memory\n[ "$1" != "${DB_FAILS:-}" ]\n',
  pnpm: 'echo "pnpm $*" >>calls\n[ "$2" != "${PNPM_FAILS:-}" ]\n',
};
for (const [file, body] of Object.entries(stubs)) {
  writeFileSync(join(scratch, file), `#!/usr/bin/env bash\n${body}`);
  chmodSync(join(scratch, file), 0o755);
}
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function integration(env: Record<string, string>, args: string[] = []) {
  writeFileSync(join(scratch, 'calls'), '');
  const result = run('bash', [join(scratch, 'scripts/ci/db-integration.sh'), ...args], {
    env: {
      COMPOSE_PROJECT_NAME: 'aibos-ci',
      PATH: `${scratch}${delimiter}${process.env['PATH'] ?? ''}`,
      ...env,
    },
  });
  const calls = readFileSync(join(scratch, 'calls'), 'utf8').split('\n').filter(Boolean);
  return { ...result, calls };
}

describe('db-integration.sh', () => {
  it.each(['', 'aibos-dev', 'aibos', 'aibos-ci-copy'])(
    'refuses project "%s" without running anything',
    (project) => {
      const result = integration({ COMPOSE_PROJECT_NAME: project });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('must end in -ci');
      expect(result.calls).toEqual([]);
    },
  );

  it.each(['', 'db-tests', 'db-leak', 'db-check', '--no-gate'])(
    'keeps the data directory in memory with the argument "%s"',
    (argument) => {
      const args = argument === '' ? [] : [argument];
      writeFileSync(join(scratch, 'memory'), '');
      expect(integration({ AIBOS_DB_IN_MEMORY: '' }, args).status).toBe(0);
      const seen = readFileSync(join(scratch, 'memory'), 'utf8').split('\n').slice(0, -1);
      // The gate step or the start, and the teardown.
      expect(seen).toEqual(['1', '1']);
    },
  );

  it('runs the database gate step and tears down', () => {
    const result = integration({});
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(['gate db', 'db reset']);
  });

  it.each(['1', '2', '3'])(
    'exits with the status %s of the gate, shows the logs and tears down',
    (status) => {
      const result = integration({ GATE_EXIT: status });
      expect(result.status).toBe(Number(status));
      expect(result.calls).toEqual(['gate db', 'db logs', 'db reset']);
    },
  );

  it.each(['logs', 'reset'])('keeps the status of the gate when "db %s" fails', (command) => {
    const result = integration({ GATE_EXIT: '3', DB_FAILS: command });
    expect(result.status).toBe(3);
    expect(result.calls).toEqual(['gate db', 'db logs', 'db reset']);
  });

  it('runs the named scripts after the gate step, before the teardown', () => {
    const result = integration({}, ['test:leak', 'test:unstable']);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      'gate db',
      'pnpm run test:leak',
      'pnpm run test:unstable',
      'db reset',
    ]);
  });

  it('is red when a named script fails, and still tears down', () => {
    const result = integration({ PNPM_FAILS: 'test:leak' }, ['test:leak']);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual(['gate db', 'pnpm run test:leak', 'db logs', 'db reset']);
  });

  const PARTS = ['db-tests', 'db-leak', 'db-check'];

  it.each(PARTS)(
    'runs only the part %s of the gate step when it is named, and tears down',
    (part) => {
      const result = integration({}, [part]);
      expect(result.status).toBe(0);
      expect(result.calls).toEqual([`gate ${part}`, 'db reset']);
    },
  );

  it.each(PARTS)('is red when the part %s fails, with the logs and the teardown', (part) => {
    const result = integration({ GATE_EXIT: '1' }, [part]);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([`gate ${part}`, 'db logs', 'db reset']);
  });

  it('refuses a part on a developer project', () => {
    const result = integration({ COMPOSE_PROJECT_NAME: 'aibos-dev' }, ['db-leak']);
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });

  it('only starts the database with --no-gate', () => {
    const result = integration({}, ['--no-gate', 'test:unstable']);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(['db up', 'pnpm run test:unstable', 'db reset']);
  });

  it('runs no script after a failed gate step', () => {
    const result = integration({ GATE_EXIT: '1' }, ['test:leak']);
    expect(result.calls).toEqual(['gate db', 'db logs', 'db reset']);
  });
});
