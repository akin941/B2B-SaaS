/**
 * One record per run of how the shadow selection did, to be added up later.
 * Usage: selection-record.ts --out <file>   (in the workflow: NEEDS_JSON, BASE_SHA, HEAD_SHA,
 * PR_LABELS). `escape` is "yes" when a targeted run would not have run something that failed,
 * "not-measurable" when that cannot be said. It decides nothing and always exits 0.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { FailedTask } from './failed-tasks.ts';
import { ALWAYS_RUN } from './full-suite-rules.ts';
import { select, type Selection } from './select-targets.ts';

type Needs = Record<string, { result?: string; outputs?: { failed?: string } } | undefined>;

export interface SelectionRecord {
  event: string;
  head: string;
  mode: 'full' | 'targeted' | 'unknown';
  rules: string[];
  selectedPackages: string[];
  failedJobs: string[];
  failedPackages: string[];
  escape: 'yes' | 'no' | 'not-measurable';
}

/** The jobs whose failures can be attributed; a failure of any other job cannot. */
const ATTRIBUTABLE = ['test', 'ci-selftest', 'db-tests', 'db-leak', 'db-check'];

/** The tasks the `test` job names. */
function namedTests(needs: Needs): FailedTask[] {
  if (needs['test']?.result !== 'failure') return [];
  try {
    return JSON.parse(needs['test'].outputs?.failed ?? '[]') as FailedTask[];
  } catch {
    return [];
  }
}

/** And the root self-tests, which run in a job of their own: its result is their result. */
function failedTests(needs: Needs): FailedTask[] {
  const self = needs['ci-selftest']?.result === 'failure';
  return [...namedTests(needs), ...(self ? [{ id: '//#test:root', directory: '' }] : [])];
}

function included(task: FailedTask, selection: Selection): boolean {
  const [name = ''] = task.id.split('#');
  // The root task is in no package: only the root tests of alwaysRun cover it.
  if (name === '//') return selection.alwaysRun.includes('root-tests');
  const always = selection.alwaysRun.flatMap((suite) => ALWAYS_RUN[suite] ?? []);
  return (
    selection.selectedPackages.includes(name) ||
    always.some((pattern) => pattern.test(`${task.directory}/`))
  );
}

/** `selection` undefined: it could not be computed. */
export function record(
  event: string,
  head: string,
  selection: Selection | undefined,
  needs: Needs,
): SelectionRecord {
  const failedJobs = Object.keys(needs).filter((job) => needs[job]?.result !== 'success');
  const tests = failedTests(needs);
  const unattributed =
    Object.keys(needs).length === 0 ||
    failedJobs.some((job) => !ATTRIBUTABLE.includes(job) || needs[job]?.result !== 'failure') ||
    (needs['test']?.result === 'failure' && namedTests(needs).length === 0);
  let escape: SelectionRecord['escape'] = 'not-measurable';
  if (selection?.mode === 'full') {
    escape = 'no';
  } else if (selection) {
    if (tests.some((task) => !included(task, selection))) escape = 'yes';
    else if (!unattributed) escape = 'no';
  }
  return {
    event,
    head,
    mode: selection?.mode ?? 'unknown',
    rules: [...new Set(selection?.reasons.map((reason) => reason.rule))],
    selectedPackages: selection?.selectedPackages ?? [],
    failedJobs,
    failedPackages: tests.map((task) => task.id),
    escape,
  };
}

function computed(event: string): Selection | undefined {
  const env = process.env;
  try {
    const labels = JSON.parse(env['PR_LABELS'] ?? '') as string[];
    return select(env['BASE_SHA'] ?? '', env['HEAD_SHA'] ?? '', labels);
  } catch (error) {
    if (event === 'pull_request') {
      console.error(`selection-record: ${error instanceof Error ? error.message : String(error)}`);
    }
    return undefined;
  }
}

function main(): void {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const env = process.env;
  const event = env['GITHUB_EVENT_NAME'] ?? '';
  const pullRequest = event === 'pull_request';
  const result = record(
    event,
    (pullRequest ? env['HEAD_SHA'] : env['GITHUB_SHA']) ?? '',
    pullRequest ? computed(event) : undefined,
    JSON.parse(env['NEEDS_JSON'] ?? '{}') as Needs,
  );
  const json = JSON.stringify(result);
  console.log(json);
  if (values.out !== undefined) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, `${json}\n`);
  }
  const summary = env['GITHUB_STEP_SUMMARY'];
  if (summary) {
    appendFileSync(summary, `### Selection record (shadow)\n\n\`\`\`json\n${json}\n\`\`\`\n`);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`selection-record: ${error instanceof Error ? error.message : String(error)}`);
  }
}
