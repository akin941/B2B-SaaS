import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ci, run } from './helpers.ts';

const gate = (needs: string) =>
  run(process.execPath, [join(ci, 'aggregate-gate.ts')], { env: { NEEDS_JSON: needs } });

const ok = { result: 'success', outputs: {} };

describe('aggregate-gate', () => {
  it('passes when every needed job succeeded', () => {
    expect(gate(JSON.stringify({ typecheck: ok, test: ok })).status).toBe(0);
  });

  it.each([
    ['a failure', { typecheck: ok, test: { result: 'failure' } }],
    ['a cancelled job', { typecheck: ok, test: { result: 'cancelled' } }],
    ['a skipped job', { typecheck: ok, test: { result: 'skipped' } }],
    ['a missing result key', { typecheck: ok, test: { outputs: {} } }],
    ['a null job', { typecheck: ok, test: null }],
    ['a result in another case', { test: { result: 'Success' } }],
    ['an empty object', {}],
    ['an array', [ok]],
    ['a string', 'success'],
    ['null', null],
  ])('fails on %s', (_, needs) => {
    const { status, stderr } = gate(JSON.stringify(needs));
    expect(status).toBe(1);
    expect(stderr).toContain('gate: FAILED');
  });

  it.each(['', '{', 'success'])('fails on malformed JSON %j', (needs) => {
    expect(gate(needs).status).toBe(1);
  });

  it('fails when the variable is not set', () => {
    const script = join(ci, 'aggregate-gate.ts');
    expect(run('env', ['-u', 'NEEDS_JSON', process.execPath, script]).status).toBe(1);
  });
});
