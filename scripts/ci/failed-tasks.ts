/**
 * Names the tasks that failed, from the summary `turbo run --summarize` wrote, so that a crash
 * without a failed test is still known. Usage: failed-tasks.ts (after the run, at the repository
 * root): appends `failed=<JSON>` to GITHUB_OUTPUT. A record, not a check: it always exits 0 and
 * writes nothing when there is no summary.
 */
import { appendFileSync, globSync, readFileSync, statSync } from 'node:fs';

export const SUMMARIES = '.turbo/runs/*.json';

export interface FailedTask {
  id: string;
  /** The package's directory; empty for a root task. */
  directory: string;
}

/** The tasks of the newest summary that did not succeed; undefined without a summary. */
export function failedTasks(): FailedTask[] | undefined {
  const newest = globSync(SUMMARIES).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  const file = newest.at(-1);
  if (file === undefined) return undefined;
  const { tasks } = JSON.parse(readFileSync(file, 'utf8')) as {
    tasks: { taskId: string; directory?: string; execution?: { exitCode?: number } }[];
  };
  return tasks
    .filter((task) => task.execution?.exitCode !== 0)
    .map((task) => ({ id: task.taskId, directory: task.directory ?? '' }));
}

if (import.meta.main) {
  try {
    const failed = failedTasks();
    const output = process.env['GITHUB_OUTPUT'];
    if (failed && output) appendFileSync(output, `failed=${JSON.stringify(failed)}\n`);
  } catch (error) {
    console.error(`failed-tasks: ${error instanceof Error ? error.message : String(error)}`);
  }
}
