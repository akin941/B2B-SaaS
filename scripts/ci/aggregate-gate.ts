/**
 * Decides the `gate` check from the `needs` context of the workflow, passed as JSON in the
 * NEEDS_JSON environment variable. Only `success` passes: a skipped, cancelled, failed or
 * missing result fails, and so does anything that cannot be read.
 */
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
  return jobs.flatMap(([job, value]) => {
    const result = (value as { result?: unknown } | null)?.result;
    return result === 'success'
      ? []
      : [
          `job ${JSON.stringify(job)}: ${result === undefined ? 'no result' : JSON.stringify(result)}`,
        ];
  });
}

const found = problems(process.env['NEEDS_JSON']);
if (found.length > 0) {
  console.error(['gate: FAILED', ...found.map((line) => `  - ${line}`)].join('\n'));
  process.exitCode = 1;
} else {
  console.log('gate: PASSED, every needed job succeeded');
}
