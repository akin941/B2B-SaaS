import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REQUIRED_JOBS } from '../gate-contract.ts';
import { ci, root, run } from './helpers.ts';

const gate = (needs: string) =>
  run(process.execPath, [join(ci, 'aggregate-gate.ts')], { env: { NEEDS_JSON: needs } });

const ok = { result: 'success', outputs: {} };
/** Every required job green, with these changes; undefined takes a job out. */
const all = (changes: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries({
      ...Object.fromEntries(REQUIRED_JOBS.map((job) => [job, ok])),
      ...changes,
    }).filter(([, value]) => value !== undefined),
  );

describe('aggregate-gate', () => {
  it('passes when every needed job succeeded', () => {
    expect(gate(JSON.stringify(all())).status).toBe(0);
  });

  it.each([
    ['a failure', all({ test: { result: 'failure' } })],
    ['a cancelled job', all({ test: { result: 'cancelled' } })],
    ['a skipped job', all({ test: { result: 'skipped' } })],
    ['a missing result key', all({ test: { outputs: {} } })],
    ['a null job', all({ test: null })],
    ['a result in another case', all({ test: { result: 'Success' } })],
    ['an empty object', {}],
    ['an array', [ok]],
    ['a string', 'success'],
    ['null', null],
  ])('fails on %s', (_, needs) => {
    const { status, stderr } = gate(JSON.stringify(needs));
    expect(status).toBe(1);
    expect(stderr).toContain('gate: FAILED');
  });

  const database = ['db-tests', 'db-leak', 'db-check'];
  const bad = [{ result: 'failure' }, { result: 'cancelled' }, { result: 'skipped' }, {}];

  it.each(database)('fails when %s did anything but succeed', (job) => {
    const green = all();
    expect(gate(JSON.stringify(green)).status).toBe(0);
    for (const value of bad) {
      const { status, stderr } = gate(JSON.stringify({ ...green, [job]: value }));
      expect(status).toBe(1);
      expect(stderr).toContain(job);
    }
  });

  it.each(REQUIRED_JOBS)('fails when %s is not among the needed jobs', (job) => {
    const { status, stderr } = gate(JSON.stringify(all({ [job]: undefined })));
    expect(status).toBe(1);
    expect(stderr).toContain(`job "${job}": required, but not needed by gate`);
    // Who means the change needs to know where the two lists are.
    expect(stderr).toContain('.github/workflows/ci.yml');
    expect(stderr).toContain('scripts/ci/gate-contract.ts');
  });

  it('fails on a job the list does not know, green as it is', () => {
    const { status, stderr } = gate(JSON.stringify(all({ extra: ok })));
    expect(status).toBe(1);
    expect(stderr).toContain('job "extra": not in the list of required jobs');
    expect(stderr).toContain('REQUIRED_JOBS in scripts/ci/gate-contract.ts');
  });

  it.each(['', '{', 'success'])('fails on malformed JSON %j', (needs) => {
    expect(gate(needs).status).toBe(1);
  });

  it('fails when the variable is not set', () => {
    const script = join(ci, 'aggregate-gate.ts');
    expect(run('env', ['-u', 'NEEDS_JSON', process.execPath, script]).status).toBe(1);
  });
});

/** The real script beside a changed ci.yml: what stays red when the self-tests are switched off. */
describe('aggregate-gate on a ci.yml that drops self-tests', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'aggregate-'));
  mkdirSync(join(scratch, 'scripts/ci'), { recursive: true });
  mkdirSync(join(scratch, '.github/workflows'), { recursive: true });
  for (const file of [
    'aggregate-gate.ts',
    'gate-contract.ts',
    'output.ts',
    'shards.ts',
    'suite-shards.ts',
  ]) {
    cpSync(join(ci, file), join(scratch, 'scripts/ci', file));
  }
  writeFileSync(join(scratch, 'package.json'), '{ "type": "module" }');
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const real = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

  function decide(workflow: string) {
    writeFileSync(join(scratch, '.github/workflows/ci.yml'), workflow);
    const script = join(scratch, 'scripts/ci/aggregate-gate.ts');
    return run(process.execPath, [script], { env: { NEEDS_JSON: JSON.stringify(all()) } });
  }

  it('passes on the real one', () => {
    expect(decide(real).stderr).toBe('');
    expect(decide(real).status).toBe(0);
  });

  const job = / {2}ci-selftest:\n[\s\S]*?"\$SELFTEST_SHARD"\n/;
  const step = 'run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"';
  it.each<[string, string | RegExp, string]>([
    ['one shard only', 'shard: [scans, gates]', 'shard: [scans]'],
    ['the other shard only', 'shard: [scans, gates]', 'shard: [gates]'],
    ['no job', job, ''],
    ['a hollow step', step, "run: 'true'"],
    ['a skipped step', step, `${step}\n        if: false`],
    ['a failure that passes', '    name: ci-selftest\n', '$&    continue-on-error: true\n'],
    ['an excluded shard', 'shard: [scans, gates]', '$&\n        exclude: [{ shard: gates }]'],
    ['a second job of the name', job, '$&$&'],
  ])('fails with %s', (_, from, to) => {
    const changed = real.replace(from, to);
    expect(changed).not.toBe(real);
    const { status, stderr } = decide(changed);
    expect(status).toBe(1);
    expect(stderr).toContain('ci-selftest');
    expect(stderr).toContain('scripts/ci/gate-contract.ts');
  });

  it('fails when there is no ci.yml to read', () => {
    rmSync(join(scratch, '.github/workflows/ci.yml'));
    const script = join(scratch, 'scripts/ci/aggregate-gate.ts');
    const result = run(process.execPath, [script], { env: { NEEDS_JSON: JSON.stringify(all()) } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ci.yml cannot be checked');
  });
});
