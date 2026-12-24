/** A read that Node would cut fails by name, and `pnpm boundaries` judges the count, not the byte. */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { outputOf, readOutput } from '../output.ts';
import { ci, run } from './helpers.ts';

const stubs = mkdtempSync(join(tmpdir(), 'depcruise-stub-'));
afterAll(() => {
  rmSync(stubs, { recursive: true, force: true });
});

const print = (bytes: number) => ['-e', `process.stdout.write('x'.repeat(${String(bytes)}))`];

describe('reading what a command prints', () => {
  it('reads more than the megabyte Node reads by default', () => {
    expect(outputOf(process.execPath, print(3 * 1024 * 1024))).toHaveLength(3 * 1024 * 1024);
  });

  it('names a read that is cut', () => {
    expect(() => readOutput(process.execPath, print(2000), { maxBuffer: 1000 })).toThrow(
      /^output of ".+" was cut: more than 1000 bytes$/,
    );
  });

  it('fails for a command that cannot run or does not succeed', () => {
    expect(() => readOutput(join(stubs, 'absent'), [])).toThrow('could not run');
    expect(() => outputOf(process.execPath, ['-e', 'process.exit(3)'])).toThrow('exit 3');
    expect(readOutput(process.execPath, ['-e', 'process.exit(3)']).status).toBe(3);
  });
});

/** boundaries.ts with a `depcruise` of our own, which reports `summary` and exits with its byte. */
function boundaries(report: string, status: number) {
  const stub = (name: string, body: string) => {
    writeFileSync(join(stubs, name), `#!/usr/bin/env node\n${body}\n`);
    chmodSync(join(stubs, name), 0o755);
  };
  stub(
    'depcruise',
    `process.stdout.write(${JSON.stringify(report)}); process.exitCode = ${String(status)};`,
  );
  stub('depcruise-fmt', "process.stdin.resume(); console.log('shown');");
  return run(process.execPath, [join(ci, 'boundaries.ts')], {
    env: { PATH: `${stubs}${delimiter}${process.env['PATH'] ?? ''}` },
  });
}

const counted = (error: number) => JSON.stringify({ summary: { error } });

describe('pnpm boundaries', () => {
  it('is green with no error', () => {
    expect(boundaries(counted(0), 0).status).toBe(0);
  });

  it.each([1, 255, 256, 512])('is red with %i errors, whatever the status says', (errors) => {
    // What a process that exits with the number leaves of it.
    expect(boundaries(counted(errors), 0).status).toBe(1);
  });

  it.each([
    ['no report', '', 0],
    ['a report without a count', '{ "summary": {} }', 0],
    ['a failure beside a clean count', counted(0), 1],
  ])('is red with %s', (_, report, status) => {
    expect(boundaries(report, status).status).not.toBe(0);
  });
});
