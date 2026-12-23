/**
 * The real `pnpm test:leak` as a child process: findings alone are worth nothing if the command
 * that CI runs still succeeds. Only the file that judges the migrated schema runs here; the whole
 * command is the next part of the same gate step.
 */
import { describe, expect, it } from 'vitest';
import { run } from './helpers.ts';

function leakGate(extra?: string) {
  const env = { NO_COLOR: '1', ...(extra !== undefined && { LEAK_GATE_EXTRA_MIGRATIONS: extra }) };
  const { status, stdout, stderr } = run('pnpm', ['test:leak', 'behaviour.db.test'], { env });
  return { status, output: stdout + stderr };
}

const TABLES = 'app.leak_sample, app.leak_sample_child';

// One command took 59 s on a quiet machine, and takes longer beside other suites; a limit that is too short
// says nothing about leaks.
describe('pnpm test:leak', { timeout: 300_000 }, () => {
  it('succeeds on the clean schema and names what it checked', () => {
    const { status, output } = leakGate();
    expect(output).toContain(TABLES);
    expect(output).toMatch(/runtime: checked \d+ table\(s\)/);
    expect(status).toBe(0);
  });

  it('exits non-zero on a schema that leaks, from the catalog and from the behaviour', () => {
    const { status, output } = leakGate('leaking-migrations');
    expect(status).not.toBe(0);
    expect(status).not.toBeNull();
    expect(output).toMatch(/× .*has no catalog leak/);
    expect(output).toMatch(/× .*keeps every tenant table apart in every statement/);
    expect(output).toMatch(/× .*in every statement: through withTenantTx and the pooler/);
    expect(output).toContain('"check": "foreign-select"');
    expect(output).toContain('"rule": "policy-exact"');
    // It added to the clean run and left nothing out.
    expect(output).toContain(TABLES);
  });

  it('fails when the extra migrations do not exist, instead of leaving them out', () => {
    const { status, output } = leakGate('no-such-directory');
    expect(status).not.toBe(0);
    expect(output).toContain('must name a directory of packages/testing/fixtures');
  });
});
