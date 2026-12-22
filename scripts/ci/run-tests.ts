/**
 * Runs the test suites with a JSON report each, for the post-merge and nightly tiers: the reports
 * feed measure-escape, and with several runs a test with mixed results is listed as unstable.
 * Usage: run-tests.ts [--runs <n>] [--db] [--out <directory>]
 * Nothing is retried: every run happens, and one failure in any of them is red.
 * Exit: 0 all passed, 1 failed or unstable, 2 the suites could not be run or read.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, globSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readReport } from './test-report.ts';

/** Under dist/, which git ignores; every package writes its own. */
const REPORT = 'dist/vitest-report.json';
const REPORTS = [REPORT, `{apps,packages,modules}/*/${REPORT}`];
const REPORTER = ['--reporter=default', '--reporter=json', `--outputFile.json=${REPORT}`];

interface Command {
  suite: string;
  args: string[];
}

/** The same tasks as `pnpm test`, and with --db the parts of the root `test:db` script. */
function commands(database: boolean): Command[] {
  const unit: Command = {
    suite: 'unit',
    // --continue: a failing package must not hide the results of the others.
    args: [
      'exec',
      'turbo',
      'run',
      'test',
      '//#test:root',
      '--force',
      '--continue=always',
      '--',
    ].concat(REPORTER),
  };
  if (!database) return [unit];
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const script = scripts?.['test:db'];
  if (!script) throw new Error('package.json has no test:db script');
  return [
    unit,
    ...script.split(' && ').map((part, index) => ({
      suite: `db${String(index + 1)}`,
      args: ['exec', 'sh', '-c', `${part} ${REPORTER.join(' ')}`],
    })),
  ];
}

function main(): void {
  const { values } = parseArgs({
    options: { runs: { type: 'string' }, db: { type: 'boolean' }, out: { type: 'string' } },
  });
  const runs = Number(values.runs ?? '1');
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive number');
  const out = values.out ?? 'dist/test-reports';
  mkdirSync(out, { recursive: true });
  const root = resolve('.');

  /** Test (or file) -> its result in each run it appeared in. */
  const results = new Map<string, Map<number, string>>();
  const problems: string[] = [];
  const record = (id: string, run: number, status: string): void => {
    const seen = results.get(id) ?? new Map<number, string>();
    // The same title twice in a file: the worse result stands.
    if (seen.get(run) !== 'failed') seen.set(run, status);
    results.set(id, seen);
  };

  for (let run = 1; run <= runs; run += 1) {
    for (const { suite, args } of commands(values.db === true)) {
      console.log(`run-tests: run ${String(run)} of ${String(runs)}, ${suite}`);
      // A report left from an earlier run must not speak for this one.
      for (const stale of globSync(REPORTS)) rmSync(stale);
      const { status } = spawnSync('pnpm', args, { stdio: 'inherit' });
      const written = globSync(REPORTS).sort();
      if (written.length === 0)
        throw new Error(`${suite} wrote no report (exit ${String(status)})`);
      let failures = 0;
      for (const [index, file] of written.entries()) {
        copyFileSync(file, join(out, `run${String(run)}-${suite}-${String(index + 1)}.json`));
        for (const result of readReport(file)) {
          const name = relative(root, result.name);
          record(name, run, result.status);
          if (result.status === 'failed') failures += 1;
          for (const test of result.assertionResults) {
            record(`${name} > ${test.fullName}`, run, test.status);
          }
        }
      }
      if (status !== 0) {
        problems.push(
          `run ${String(run)}: ${suite} exited ${String(status)} with ${String(failures)} failed files`,
        );
      }
    }
  }

  // A title can be generated (a random name in it): such a test is in one run only. That alone is
  // no mixed result; a failure that was not there in every run is.
  const unstable: string[] = [];
  const failed: string[] = [];
  let once = 0;
  for (const [id, seen] of results) {
    const statuses = new Set(seen.values());
    const everyRun = seen.size === runs;
    if (statuses.size > 1 || (statuses.has('failed') && !everyRun)) unstable.push(id);
    else if (statuses.has('failed')) failed.push(id);
    else if (!everyRun) once += 1;
  }
  if (once > 0) {
    console.log(`run-tests: ${String(once)} titles that passed are not in every run`);
  }
  if (unstable.length === 0 && failed.length === 0 && problems.length === 0) {
    console.log(`run-tests: PASSED (${String(runs)} runs, ${String(results.size)} results)`);
    return;
  }
  const show = (title: string, list: string[]) =>
    list.length === 0 ? [] : [title, ...list.sort().map((line) => `  ${JSON.stringify(line)}`)];
  const text = [
    'run-tests: FAILED',
    ...show('unstable (mixed results between runs):', unstable),
    ...show('failed in every run:', failed),
    ...show('suites:', problems),
  ].join('\n');
  console.error(text);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `### Tests\n\n\`\`\`\n${text}\n\`\`\`\n`);
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`run-tests: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
