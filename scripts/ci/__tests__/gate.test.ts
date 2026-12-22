/** Runs the real gate.sh in a scratch directory where `pnpm` is a stub that fails on demand. */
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

const scratch = mkdtempSync(join(tmpdir(), 'gate-'));
mkdirSync(join(scratch, 'scripts/ci'), { recursive: true });
cpSync(join(ci, 'gate.sh'), join(scratch, 'scripts/ci/gate.sh'));
mkdirSync(join(scratch, 'bin'));
writeFileSync(
  join(scratch, 'bin/pnpm'),
  '#!/usr/bin/env bash\necho "$* force=$TURBO_FORCE" >> calls\n' +
    'for bad in $FAIL; do case " $* " in *" $bad "*) exit 3 ;; esac; done\n',
);
chmodSync(join(scratch, 'bin/pnpm'), 0o755);
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const COMMANDS = [
  'install --frozen-lockfile',
  'run typecheck',
  'run lint',
  'run format:check',
  'run boundaries',
  'run test',
];

function gate(fail = '', steps: string[] = []) {
  writeFileSync(join(scratch, 'calls'), '');
  const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), ...steps], {
    env: {
      FAIL: fail,
      TURBO_FORCE: 'false',
      PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
    },
  });
  const calls = readFileSync(join(scratch, 'calls'), 'utf8').split('\n').filter(Boolean);
  return { ...result, calls };
}

describe('gate.sh', () => {
  it('runs every step in order, without the Turborepo cache, and passes', () => {
    const { status, stdout, calls } = gate();
    expect(status).toBe(0);
    expect(calls).toEqual(COMMANDS.map((command) => `${command} force=true`));
    expect(stdout).toContain('gate: PASSED (6 steps)');
  });

  it.each([
    ['install', 'install'],
    ['typecheck', 'typecheck'],
    ['lint', 'lint'],
    ['format', 'format:check'],
    ['boundaries', 'boundaries'],
    ['test', 'test'],
  ])('fails when %s fails, whatever the other steps do', (step, argument) => {
    const { status, stdout, calls } = gate(argument);
    expect(status).toBe(1);
    expect(stdout).toContain(`gate: ${step} FAIL (exit 3)`);
    expect(stdout).toContain(`gate: FAILED (${step})`);
    expect(stdout).not.toContain('gate: PASSED');
    expect(calls).toHaveLength(COMMANDS.length);
  });

  it('runs only the requested steps', () => {
    const { status, calls } = gate('', ['lint', 'format']);
    expect(status).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it('fails a selection whose first step fails and whose last step passes', () => {
    expect(gate('lint', ['lint', 'format']).status).toBe(1);
  });

  it.each(['lint format', 'install typecheck lint format boundaries test', 'test ', ''])(
    'refuses the single argument %j, which is not one step',
    (argument) => {
      const { status, stdout, calls } = gate('install typecheck lint format:check test', [
        argument,
      ]);
      expect(status).toBe(2);
      expect(stdout).not.toContain('gate: PASSED');
      expect(calls).toEqual([]);
    },
  );

  it('refuses an unknown step without running anything', () => {
    const { status, calls } = gate('', ['lint', 'tset']);
    expect(status).toBe(2);
    expect(calls).toEqual([]);
  });
});
