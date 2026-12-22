/**
 * Writes how long each job of this run waited for a runner and ran, to the log and the job
 * summary. A record, not a check: it never fails a run, it says when it has nothing to show.
 */
import { appendFileSync } from 'node:fs';

interface Job {
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
}

const seconds = (from: string | null, to: string | null): string => {
  const value = (Date.parse(to ?? '') - Date.parse(from ?? '')) / 1000;
  return Number.isFinite(value) && value >= 0 ? `${String(Math.round(value))} s` : '-';
};

async function table(): Promise<string> {
  const env = process.env;
  const [api, repository, run] = ['GITHUB_API_URL', 'GITHUB_REPOSITORY', 'GITHUB_RUN_ID'].map(
    (name) => env[name],
  );
  if (!api || !repository || !run) throw new Error('not in a workflow run');
  const attempt = env['GITHUB_RUN_ATTEMPT'] ?? '1';
  const response = await fetch(
    `${api}/repos/${repository}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        ...(env['GITHUB_TOKEN'] ? { authorization: `Bearer ${env['GITHUB_TOKEN']}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) throw new Error(`the API answered ${String(response.status)}`);
  const { jobs } = (await response.json()) as { jobs: Job[] };
  return [
    '| job | waited for a runner | ran | result |',
    '|---|---|---|---|',
    ...jobs.map(
      (job) =>
        `| ${job.name.replaceAll('|', '/')} | ${seconds(job.created_at, job.started_at)} | ` +
        `${seconds(job.started_at, job.completed_at)} | ${job.conclusion ?? job.status} |`,
    ),
  ].join('\n');
}

let text: string;
try {
  text = await table();
} catch (error) {
  text = `job times not available: ${error instanceof Error ? error.message : String(error)}`;
}
console.log(text);
const summary = process.env['GITHUB_STEP_SUMMARY'];
if (summary) appendFileSync(summary, `### Job times\n\n${text}\n`);
