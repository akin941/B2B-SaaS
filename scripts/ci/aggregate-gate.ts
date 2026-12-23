/**
 * Decides the `gate` check from the `needs` context of the workflow, passed as JSON in the
 * NEEDS_JSON environment variable. Only `success` passes: a skipped, cancelled, failed or
 * missing result fails, and so does anything that cannot be read. The jobs named there must be
 * exactly those of gate-contract.ts, and ci.yml must still give the self-tests all their shards.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_JOBS, selftestJobProblems } from './gate-contract.ts';
import { shardNames } from './suite-shards.ts';

function workflowProblems(): string[] {
  try {
    const file = join(import.meta.dirname, '../../.github/workflows/ci.yml');
    return selftestJobProblems(readFileSync(file, 'utf8'), shardNames('selftest'));
  } catch (error) {
    return [`ci.yml cannot be checked: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function problems(json: string | undefined): string[] {
  let needs: unknown;
  try {
    needs = JSON.parse(json ?? '');
  } catch {
    return ['NEEDS_JSON is missing or is not valid JSON'];
  }
  if (typeof needs !== 'object' || needs === null || Array.isArray(needs)) {
    return ['NEEDS_JSON is not an object'];
  }
  const jobs = Object.entries(needs as Record<string, unknown>);
  if (jobs.length === 0) return ['NEEDS_JSON names no job'];
  const names = jobs.map(([job]) => job);
  const unlisted = [
    ...REQUIRED_JOBS.filter((job) => !names.includes(job)).map(
      (job) =>
        `job ${JSON.stringify(job)}: required, but not needed by gate (gate.needs in ` +
        '.github/workflows/ci.yml; the list is REQUIRED_JOBS in scripts/ci/gate-contract.ts)',
    ),
    ...names
      .filter((job) => !REQUIRED_JOBS.includes(job))
      .map(
        (job) =>
          `job ${JSON.stringify(job)}: not in the list of required jobs ` +
          '(add it to REQUIRED_JOBS in scripts/ci/gate-contract.ts)',
      ),
  ];
  const results = jobs.flatMap(([job, value]) => {
    const result = (value as { result?: unknown } | null)?.result;
    return result === 'success'
      ? []
      : [
          `job ${JSON.stringify(job)}: ${result === undefined ? 'no result' : JSON.stringify(result)}`,
        ];
  });
  return [...unlisted, ...results];
}

const found = [...problems(process.env['NEEDS_JSON']), ...workflowProblems()];
if (found.length > 0) {
  console.error(['gate: FAILED', ...found.map((line) => `  - ${line}`)].join('\n'));
  process.exitCode = 1;
} else {
  console.log('gate: PASSED, every needed job succeeded');
}
