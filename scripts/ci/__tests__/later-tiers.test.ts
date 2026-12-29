/** Escape measurement, repeated test runs and the job times. No network, no real suite. */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Selection } from '../select-targets.ts';
import { DATABASE_SCRIPTS } from '../test-report.ts';
import { ci, root, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'tiers-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});
const write = (file: string, content: string): void => {
  mkdirSync(join(scratch, file, '..'), { recursive: true });
  writeFileSync(join(scratch, file), content);
};
const report = (dir: string, files: Record<string, 'passed' | 'failed'>): string =>
  JSON.stringify({
    testResults: Object.entries(files).map(([file, status]) => ({
      name: join(dir, file),
      status,
      assertionResults: [{ fullName: 'works', status }],
    })),
  });

describe('measure-escape', () => {
  write('modules/crm/package.json', '{"name":"crm"}');
  write('modules/work/package.json', '{"name":"work"}');
  const selection: Selection = {
    mode: 'targeted',
    reasons: [],
    changedPackages: ['crm'],
    selectedPackages: ['crm'],
    alwaysRun: ['leak-gate', 'authorization-tests', 'migration-check', 'root-tests'],
  };

  const clean = [{ run: 1, suite: 'unit', exit: 1, unaccounted: [] as string[] }];

  function measure(
    failed: string[],
    selected: unknown = selection,
    raw?: string,
    outcome: unknown = { suites: clean },
  ) {
    write('selection.json', JSON.stringify(selected));
    const files = Object.fromEntries(failed.map((file) => [file, 'failed' as const]));
    write(
      'reports/a.json',
      raw ?? report(scratch, { 'modules/work/test/ok.test.ts': 'passed', ...files }),
    );
    if (outcome === null) rmSync(join(scratch, 'reports/outcome.json'), { force: true });
    else write('reports/outcome.json', JSON.stringify(outcome));
    return run(
      process.execPath,
      [join(ci, 'measure-escape.ts'), '--selection', 'selection.json', '--reports', 'reports'],
      { cwd: scratch, env: { GITHUB_STEP_SUMMARY: '' } },
    );
  }

  it.each([
    'modules/crm/test/a.test.ts',
    'packages/authz/test/a.test.ts',
    'packages/testing/test/leak.test.ts',
    'modules/work/test/a.db.test.ts',
    'scripts/ci/__tests__/a.test.ts',
  ])('a failure in %s is no escape', (file) => {
    const result = measure([file]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1 failed test files, 0 escapes');
  });

  it.each(['modules/work/test/a.test.ts', 'modules/gone/test/a.test.ts'])(
    'a failure in %s is reported as an escape',
    (file) => {
      const result = measure([file, 'modules/crm/test/a.test.ts']);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('2 failed test files, 1 escapes');
      expect(result.stdout).toContain(`escape: "${file}"`);
      expect(result.stdout).toContain('defect of a selection rule or of the dependency graph');
    },
  );

  it('a package that crashed without a failed test is not measurable, not "no escape"', () => {
    const crashed = [{ run: 1, suite: 'unit', exit: 1, unaccounted: ['work#test'] }];
    const result = measure([], selection, undefined, { suites: crashed });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('0 failed test files, 0 escapes, 1 not measurable');
    expect(result.stdout).toContain('run 1 unit: work#test');
    expect(result.stdout).toContain('cannot count as free of escapes');
    expect(result.stdout).not.toContain('No failed test file was found');
    expect(result.stdout).toContain('Not measured here: typecheck, lint');
  });

  it('reports without an outcome are not measurable', () => {
    const result = measure([], selection, undefined, null);
    expect(result.stdout).toContain('1 not measurable');
  });

  it('an outcome that is none is an error', () => {
    expect(measure([], selection, undefined, {}).status).toBe(2);
  });

  it('nothing is an escape from a full run', () => {
    const result = measure(['modules/work/test/a.test.ts'], { ...selection, mode: 'full' });
    expect(result.stdout).toContain('0 escapes');
  });

  it('an always-run suite that the selection does not list does not cover a file', () => {
    const result = measure(['packages/authz/test/a.test.ts'], { ...selection, alwaysRun: [] });
    expect(result.stdout).toContain('1 escapes');
  });

  it.each<[string, unknown, string | undefined]>([
    ['a report that is not JSON', selection, '{'],
    ['a report without results', selection, '{}'],
    ['a report with a nameless result', selection, '{"testResults":[{"status":"failed"}]}'],
    ['a selection without packages', { mode: 'targeted' }, undefined],
    ['an unknown mode', { ...selection, mode: 'none' }, undefined],
  ])('%s is an error', (_, selected, raw) => {
    const result = measure([], selected, raw);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
  });

  it('no report at all is an error', () => {
    mkdirSync(join(scratch, 'none'), { recursive: true });
    write('selection.json', JSON.stringify(selection));
    const args = [
      join(ci, 'measure-escape.ts'),
      '--selection',
      'selection.json',
      '--reports',
      'none',
    ];
    expect(run(process.execPath, args, { cwd: scratch }).status).toBe(2);
  });
});

describe('run-tests', () => {
  /**
   * A `pnpm` whose n-th call writes the report that PLAN names for it: "p" passes, "f" fails,
   * "x" fails to run without a report, "c" exits 1 with a report that has no failure. "g" and "G" pass and fail under a title of their own.
   */
  const bin = join(scratch, 'bin');
  write(
    'bin/pnpm',
    `#!/usr/bin/env node
const fs = require('node:fs');
const count = Number(fs.existsSync('count') ? fs.readFileSync('count', 'utf8') : 0);
fs.writeFileSync('count', String(count + 1));
fs.appendFileSync('calls', process.argv.slice(2).join(' ') + '\\n');
if (process.env.LEAK_MUTATION_SHARD !== undefined) fs.appendFileSync('narrowed', 'x');
const step = process.env.PLAN[count];
// What turbo --summarize writes; "c" crashes a package without any failed result.
fs.mkdirSync('.turbo/runs', { recursive: true });
fs.writeFileSync('.turbo/runs/r.json', JSON.stringify({ tasks: [{ taskId: 'crm#test',
  directory: 'modules/crm', execution: { exitCode: 'fFGc'.includes(step) ? 1 : 0 } }] }));
if (step === 'x') process.exit(1);
const status = step.toLowerCase() === 'f' || step === 'G' ? 'failed' : 'passed';
const title = step.toLowerCase() === 'g' ? 'generated ' + count : 'flips';
fs.mkdirSync('modules/crm/dist', { recursive: true });
fs.writeFileSync('modules/crm/dist/vitest-report.json', JSON.stringify({ testResults: [{
  name: process.cwd() + '/modules/crm/a.test.ts', status,
  assertionResults: [{ fullName: title, status }] }] }));
process.exit(status === 'failed' || step === 'c' ? 1 : 0);
`,
  );
  chmodSync(join(bin, 'pnpm'), 0o755);

  function suites(plan: string, args: string[]) {
    const dir = mkdtempSync(join(scratch, 'run-'));
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { 'test:db': 'first db && second db', 'test:leak': 'leak gate' } }),
    );
    const result = run(process.execPath, [join(ci, 'run-tests.ts'), ...args], {
      cwd: dir,
      env: {
        PLAN: plan,
        PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
        GITHUB_STEP_SUMMARY: '',
      },
    });
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
    const written = readFileSync(join(dir, 'dist/test-reports/outcome.json'), 'utf8');
    const unaccounted = (
      JSON.parse(written) as { suites: { unaccounted: string[] }[] }
    ).suites.flatMap((suite) => suite.unaccounted);
    return { ...result, dir, calls, unaccounted };
  }

  it('passes when every run passes, and keeps a report of each', () => {
    const result = suites('ppp', ['--runs', '3']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(3);
    expect(result.calls[0]).toContain(
      'turbo run test //#test:root --force --continue=always --summarize --',
    );
  });

  it('lists a test with mixed results and is red, without retrying', () => {
    const result = suites('pfp', ['--runs', '3']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unstable');
    expect(result.stderr).toContain('"modules/crm/a.test.ts > flips"');
    expect(result.calls).toHaveLength(3);
  });

  it('does not call a generated title unstable when it passes', () => {
    const result = suites('ggg', ['--runs', '3']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('3 titles that passed are not in every run');
  });

  it('calls a generated title that failed once unstable', () => {
    const result = suites('gGg', ['--runs', '3']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unstable');
    expect(result.stderr).toContain('> generated 1');
  });

  it('is red for a test that fails every time, and does not call it unstable', () => {
    const result = suites('fff', ['--runs', '3']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('failed in every run');
    expect(result.stderr).not.toContain('unstable');
  });

  it('records a package that crashed, and none for an ordinary failure', () => {
    const crashed = suites('c', []);
    expect(crashed.status).toBe(1);
    expect(crashed.unaccounted).toEqual(['crm#test']);
    expect(suites('f', []).unaccounted).toEqual([]);
  });

  it('lists a file that failed in every run as failed, never as unstable', () => {
    const result = suites('GGG', ['--runs', '3']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('failed in every run');
    expect(result.stderr).toContain('> generated 0 (1 of 3)');
    expect(result.stderr).not.toContain('unstable');
  });

  it('runs each part of the database scripts with the reporter', () => {
    const result = suites('pppp', ['--db']);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(4);
    expect(result.calls[1]).toMatch(/^exec sh -c first db --reporter=default --reporter=json /);
    expect(result.calls[2]).toMatch(/^exec sh -c second db --reporter=default /);
    expect(result.calls[3]).toMatch(/^exec sh -c leak gate --reporter=default /);
  });

  it('never hands the suites a part of the mutation cases', () => {
    process.env['LEAK_MUTATION_SHARD'] = '1/3';
    try {
      const result = suites('pppp', ['--db']);
      expect(result.status).toBe(0);
      expect(result.calls).toHaveLength(4);
      expect(existsSync(join(result.dir, 'narrowed'))).toBe(false);
    } finally {
      delete process.env['LEAK_MUTATION_SHARD'];
    }
  });

  it('repeats the database suites the gate runs, no fewer and no more', () => {
    const gate = readFileSync(join(ci, 'gate.sh'), 'utf8');
    const step = /^ {4}db\)\n([\s\S]*?);;/m.exec(gate)?.[1] ?? '';
    const run = [...step.matchAll(/pnpm run (test[:\w-]*)/g)].map((match) => match[1]);
    expect(run).toEqual([...DATABASE_SCRIPTS]);
  });

  it('cannot pass on a suite that wrote no report, even after one that did', () => {
    const result = suites('px', ['--runs', '2']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('wrote no report');
    expect(result.unaccounted).toEqual(['unit']);
  });

  it('refuses a number of runs that is none', () => {
    const args = [join(ci, 'run-tests.ts'), '--runs', '0'];
    expect(run(process.execPath, args, { cwd: scratch }).status).toBe(2);
  });

  it.each(DATABASE_SCRIPTS)('the root %s script is a plain chain of commands', (name) => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts[name]).toBeDefined();
    expect(scripts[name]).not.toMatch(/[;|]|(^|[^&])&($|[^&])/);
  });
});

describe('job-times', () => {
  async function jobTimes(status: number, body: unknown) {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(`${request.url ?? ''} ${request.headers.authorization ?? ''}`);
      response.writeHead(status).end(JSON.stringify(body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const summary = join(scratch, `summary-${String(status)}.md`);
    const child = spawn(process.execPath, [join(ci, 'job-times.ts')], {
      env: {
        ...process.env,
        GITHUB_API_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_RUN_ID: '7',
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_TOKEN: 'placeholder',
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    const exit = await new Promise<number | null>((done) => child.on('close', done));
    server.close();
    return { exit, seen, text: readFileSync(summary, 'utf8') };
  }

  it('writes what each job waited and ran', async () => {
    const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, '0')}Z`;
    const job = {
      created_at: at(0),
      started_at: at(5),
      conclusion: 'success',
      status: 'completed',
    };
    const result = await jobTimes(200, {
      jobs: [
        { ...job, name: 'test', completed_at: at(45) },
        { ...job, name: 'gate', completed_at: null, conclusion: null, status: 'in_progress' },
      ],
    });
    expect(result.exit).toBe(0);
    expect(result.seen).toEqual([
      '/repos/o/r/actions/runs/7/attempts/2/jobs?per_page=100 Bearer placeholder',
    ]);
    expect(result.text).toContain('| test | 5 s | 40 s | success |');
    expect(result.text).toContain('| gate | 5 s | - | in_progress |');
  });

  it('says so and does not fail when the API refuses', async () => {
    const result = await jobTimes(403, {});
    expect(result.exit).toBe(0);
    expect(result.text).toContain('job times not available: the API answered 403');
  });
});
