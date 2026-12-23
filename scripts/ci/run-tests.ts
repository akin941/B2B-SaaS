/**
 * Runs the test suites with a JSON report each, for the post-merge and nightly tiers: the reports
 * feed measure-escape, and with several runs a test with mixed results is listed as unstable.
 * Usage: run-tests.ts [--runs <n>] [--db] [--out <directory>]
 * Nothing is retried: every run happens, and one failure in any of them is red.
 * <out>/outcome.json says how each suite ended and which failures left no failed test behind.
 * Exit: 0 all passed, 1 failed or unstable, 2 the suites could not be run or read.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { failedTasks, SUMMARIES } from './failed-tasks.ts';
import { DATABASE_SCRIPTS, OUTCOME, readReport, type SuiteOutcome } from './test-report.ts';

/** Under dist/, which git ignores; every package writes its own. */
const REPORT = 'dist/vitest-report.json';
const REPORTS = [REPORT, `{apps,packages,modules,poc}/*/${REPORT}`];
const REPORTER = ['--reporter=default', '--reporter=json', `--outputFile.json=${REPORT}`];

interface Command {
  suite: string;
  args: string[];
}

/** Failed tasks of the turbo run, or the suite itself, that no failed test file stands for. */
function unaccountedFor(suite: string, exit: number | null, failures: number): string[] {
  if (exit === 0) return [];
  const failed = suite === 'unit' ? (failedTasks() ?? []) : [];
  const silent = failed.filter(({ directory }) => {
    const file = join(directory, REPORT);
    return !existsSync(file) || !readReport(file).some((result) => result.status === 'failed');
  });
  if (silent.length > 0) return silent.map((task) => task.id);
  return failures === 0 ? [suite] : [];
}

/** The same tasks as `pnpm test`, and with --db the parts of the database scripts. */
function commands(database: boolean): Command[] {
  const unit: Command = {
    suite: 'unit',
    // --continue: a failing package must not hide the results of the others. --summarize names
    // the packages that failed, also those that wrote no result.
    args: ['exec', 'turbo', 'run', 'test', '//#test:root', '--force', '--continue=always']
      .concat('--summarize', '--')
      .concat(REPORTER),
  };
  if (!database) return [unit];
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const parts = DATABASE_SCRIPTS.flatMap((name) => {
    const script = scripts?.[name];
    if (!script) throw new Error(`package.json has no ${name} script`);
    return script.split(' && ');
  });
  return [
    unit,
    ...parts.map((part, index) => ({
      suite: `db${String(index + 1)}`,
      args: ['exec', 'sh', '-c', `${part} ${REPORTER.join(' ')}`],
    })),
  ];
}

function main(): void {
  // The whole suites, always: a value left in the surroundings must not leave cases out.
  delete process.env['LEAK_MUTATION_SHARD'];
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
  const outcomes: SuiteOutcome[] = [];
  const conclude = (outcome: SuiteOutcome): void => {
    outcomes.push(outcome);
    writeFileSync(join(out, OUTCOME), `${JSON.stringify({ suites: outcomes })}\n`);
  };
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
      for (const stale of globSync([...REPORTS, SUMMARIES])) rmSync(stale);
      const { status } = spawnSync('pnpm', args, { stdio: 'inherit' });
      const written = globSync(REPORTS).sort();
      if (written.length === 0) {
        conclude({ run, suite, exit: status, unaccounted: [suite] });
        throw new Error(`${suite} wrote no report (exit ${String(status)})`);
      }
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
      conclude({ run, suite, exit: status, unaccounted: unaccountedFor(suite, status, failures) });
      if (status !== 0) {
        problems.push(
          `run ${String(run)}: ${suite} exited ${String(status)} with ${String(failures)} failed files`,
        );
      }
    }
  }

  // A file that failed in every run is failed, whatever its tests are called: its titles are
  // listed under it, never as unstable. A title can be generated (a random name in it): such a
  // test is in one run only. That alone is no mixed result; a failure not there in every run is.
  const failedInEveryRun = new Set(
    [...results]
      .filter(([id, seen]) => !id.includes(' > ') && seen.size === runs)
      .filter(([, seen]) => [...seen.values()].every((status) => status === 'failed'))
      .map(([id]) => id),
  );
  const unstable: string[] = [];
  const failed: string[] = [];
  let once = 0;
  for (const [id, seen] of results) {
    const statuses = new Set(seen.values());
    const everyRun = seen.size === runs;
    const [file = ''] = id.split(' > ');
    if (failedInEveryRun.has(file)) {
      const times = [...seen.values()].filter((status) => status === 'failed').length;
      if (times > 0) failed.push(id === file ? id : `${id} (${String(times)} of ${String(runs)})`);
    } else if (statuses.size > 1 || (statuses.has('failed') && !everyRun)) unstable.push(id);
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
    ...show('failed in every run:', failed),
    ...show('unstable (mixed results between runs):', unstable),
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
