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
for (const file of ['gate.sh', 'pnpm-env.ts']) {
  cpSync(join(ci, file), join(scratch, 'scripts/ci', file));
}
writeFileSync(join(scratch, 'package.json'), '{ "type": "module" }');
// The shard runners are not under test here: only that gate.sh hands them the shard.
writeFileSync(
  join(scratch, 'scripts/ci/suite-shards.ts'),
  "import { appendFileSync } from 'node:fs';\n" +
    "appendFileSync('calls', `suite-shards ${process.argv[2]} ${process.argv[3]}\\n`);\n" +
    "process.exitCode = process.env['FAIL'] === 'shard' ? 3 : 0;\n",
);
writeFileSync(
  join(scratch, 'scripts/ci/leak-shards.ts'),
  "import { appendFileSync } from 'node:fs';\n" +
    "appendFileSync('calls', `leak-shards ${process.argv[2]}\\n`);\n" +
    "process.exitCode = process.env['FAIL'] === 'shard' ? 3 : 0;\n",
);
mkdirSync(join(scratch, 'bin'));
writeFileSync(
  join(scratch, 'bin/pnpm'),
  '#!/usr/bin/env bash\necho "$* force=$TURBO_FORCE${LEAK_MUTATION_SHARD+ cases=$LEAK_MUTATION_SHARD}" >> calls\n' +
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
  'run boundaries:generated',
  'run boundaries:stand-ins',
  'run boundaries:paths',
  'run test --continue=always --summarize',
  'run test-tamper',
  'run gitleaks:install',
  'run secret-scan',
  'run dependency-policy',
  'run sbom:generate',
];

function gate(fail = '', steps: string[] = [], gateDb = '', extra: Record<string, string> = {}) {
  writeFileSync(join(scratch, 'calls'), '');
  const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), ...steps], {
    env: {
      FAIL: fail,
      TURBO_FORCE: 'false',
      // The suite itself may run under `GATE_DB=1 pnpm gate`.
      GATE_DB: gateDb,
      DB_CHECK_BASE: '',
      DB_SHARD: '',
      GITHUB_OUTPUT: '',
      PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
      ...extra,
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
    expect(stdout).toContain('gate: PASSED (10 steps)');
  });

  it.each([
    ['install', 'install'],
    ['typecheck', 'typecheck'],
    ['lint', 'lint'],
    ['format', 'format:check'],
    ['boundaries', 'boundaries'],
    ['boundaries', 'boundaries:generated'],
    ['boundaries', 'boundaries:stand-ins'],
    ['boundaries', 'boundaries:paths'],
    ['test', 'test'],
    ['test-tamper', 'test-tamper'],
    ['secret-scan', 'secret-scan'],
    ['dependency-policy', 'dependency-policy'],
    ['sbom', 'sbom:generate'],
  ])('fails when %s fails, whatever the other steps do', (step, argument) => {
    const { status, stdout, calls } = gate(argument);
    expect(status).toBe(1);
    expect(stdout).toContain(`gate: ${step} FAIL (exit 3)`);
    expect(stdout).toContain(`gate: FAILED (${step})`);
    expect(stdout).not.toContain('gate: PASSED');
    // A step of several commands stops at its first failure.
    const skipped =
      { boundaries: 3, 'boundaries:generated': 2, 'boundaries:stand-ins': 1 }[argument] ?? 0;
    expect(calls).toHaveLength(COMMANDS.length - skipped);
  });

  it.each(['install', 'prompt', 'warn', ''])(
    'refuses verify_deps_before_run=%j, which lets pnpm run install or continue',
    (value) => {
      writeFileSync(join(scratch, 'calls'), '');
      const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), 'install'], {
        env: {
          pnpm_config_verify_deps_before_run: value,
          PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('pnpm_config_verify_deps_before_run');
    },
  );

  it.each(['false', 'error'])('runs with verify_deps_before_run=%s', (value) => {
    const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), 'install'], {
      env: {
        FAIL: '',
        pnpm_config_verify_deps_before_run: value,
        PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
      },
    });
    expect(result.status).toBe(0);
  });

  it.each(['pnpm_config_script_shell', 'npm_config_named_registries', 'pnpm_config_pnpr_server'])(
    'refuses to run while %s is set',
    (name) => {
      const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), 'install'], {
        env: {
          [name]: 'x',
          PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(name);
    },
  );

  it('stops before the scan when gitleaks cannot be installed', () => {
    const { status, calls } = gate('gitleaks:install', ['secret-scan']);
    expect(status).toBe(1);
    expect(calls).toEqual(['run gitleaks:install force=true']);
  });

  it.each([
    'pnpm_config_minimum_release_age',
    'PNPM_CONFIG_MINIMUM_RELEASE_AGE',
    'npm_config_minimum_release_age',
    'pnpm_config_strict_dep_builds',
    'npm_config_dangerously_allow_all_builds',
    'pnpm_config_trust_policy',
    'npm_config_registry',
    'npm_config_@scope:registry',
  ])('refuses to run anything while %s is set', (name) => {
    writeFileSync(join(scratch, 'calls'), '');
    const result = run('bash', [join(scratch, 'scripts/ci/gate.sh'), 'install'], {
      env: { [name]: '0', PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}` },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(name);
    expect(readFileSync(join(scratch, 'calls'), 'utf8')).toBe('');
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

  const DB_COMMANDS = [
    'run db:up',
    'run test:db',
    'run test:leak',
    'run db:check --base origin/next',
  ];

  it('runs the database step last when GATE_DB=1', () => {
    const { status, stdout, calls } = gate('', [], '1');
    expect(status).toBe(0);
    expect(calls).toEqual([...COMMANDS, ...DB_COMMANDS].map((command) => `${command} force=true`));
    expect(stdout).toContain('gate: PASSED (11 steps)');
  });

  it.each(['db:up', 'test:db', 'test:leak', 'db:check'])(
    'fails the database step when %s fails',
    (command) => {
      const { status, stdout } = gate(command, [], '1');
      expect(status).toBe(1);
      expect(stdout).toContain('gate: db FAIL (exit 3)');
      expect(stdout).toContain('gate: FAILED (db)');
    },
  );

  it('runs the database step when it is named, without GATE_DB', () => {
    const { status, calls } = gate('', ['db']);
    expect(status).toBe(0);
    expect(calls).toHaveLength(DB_COMMANDS.length);
  });

  const PARTS = ['db-tests', 'db-leak', 'db-check'];

  it('splits the database step into parts that together run what it runs, in order', () => {
    const parts = PARTS.map((part) => gate('', [part]));
    expect(parts.map((part) => part.status)).toEqual([0, 0, 0]);
    // Each part brings up its own database; what follows is one command of the whole step.
    for (const part of parts) expect(part.calls[0]).toBe('run db:up force=true');
    expect(parts.flatMap((part) => part.calls.slice(1))).toEqual(gate('', ['db']).calls.slice(1));
    expect(gate('', ['db']).calls).toHaveLength(DB_COMMANDS.length);
  });

  it.each([
    ['db-tests', 'db:up'],
    ['db-tests', 'test:db'],
    ['db-leak', 'db:up'],
    ['db-leak', 'test:leak'],
    ['db-check', 'db:up'],
    ['db-check', 'db:check'],
  ])('fails %s when %s fails', (part, command) => {
    const { status, stdout } = gate(command, [part]);
    expect(status).toBe(1);
    expect(stdout).toContain(`gate: ${part} FAIL (exit 3)`);
  });

  it('runs one shard of the leak gate when DB_SHARD names it, and is red when it fails', () => {
    const green = gate('', ['db-leak'], '', { DB_SHARD: 'mutation' });
    expect(green.status).toBe(0);
    expect(green.calls).toEqual(['run db:up force=true', 'leak-shards mutation']);
    expect(gate('shard', ['db-leak'], '', { DB_SHARD: 'mutation' }).status).toBe(1);
  });

  it('runs one shard of the database tests when DB_SHARD names it, red when it fails', () => {
    const green = gate('', ['db-tests'], '', { DB_SHARD: 'db-package' });
    expect(green.status).toBe(0);
    expect(green.calls).toEqual(['run db:up force=true', 'suite-shards db-tests db-package']);
    expect(gate('shard', ['db-tests'], '', { DB_SHARD: 'db-package' }).status).toBe(1);
  });

  it('runs the package tests alone as test-packages, red when they fail', () => {
    const green = gate('', ['test-packages']);
    expect(green.status).toBe(0);
    expect(green.calls).toEqual(['run test:packages --continue=always --summarize force=true']);
    const red = gate('test:packages', ['test-packages']);
    expect(red.status).toBe(1);
    expect(red.stdout).toContain('gate: test-packages FAIL (exit 3)');
  });

  it('never narrows the whole database step to a shard', () => {
    const { calls } = gate('', ['db'], '', { DB_SHARD: 'mutation' });
    expect(calls).toEqual(DB_COMMANDS.map((command) => `${command} force=true`));
  });

  it.each(['db', 'db-leak'])(
    'runs every mutation case in %s whatever the surroundings say',
    (step) => {
      const { calls } = gate('', [step], '', { LEAK_MUTATION_SHARD: '1/4' });
      expect(calls).toContain('run test:leak force=true');
      expect(calls.join()).not.toContain('cases=');
    },
  );

  it('refuses an unknown step without running anything', () => {
    const { status, calls } = gate('', ['lint', 'tset']);
    expect(status).toBe(2);
    expect(calls).toEqual([]);
  });

  it('keeps the tests red and green whatever naming the failed tasks does', () => {
    // There is no failed-tasks.ts here, so naming them fails.
    const env = { GITHUB_OUTPUT: join(scratch, 'output') };
    const red = gate('test', ['test'], '', env);
    expect(red.status).toBe(1);
    expect(red.stderr).toContain('the failed tasks could not be named');
    expect(gate('', ['test'], '', env).status).toBe(0);
  });
});
