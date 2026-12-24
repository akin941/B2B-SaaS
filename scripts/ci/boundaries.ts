/**
 * `pnpm boundaries`. depcruise exits with the NUMBER of errors, and an exit status is one byte: 256
 * errors would pass. So the count is read from the report and judged here. Run at the repository
 * root.
 */
import { spawnSync } from 'node:child_process';
import { readOutput } from './output.ts';

try {
  const cruise = readOutput('depcruise', [
    '--config',
    '.dependency-cruiser.cjs',
    '--output-type',
    'json',
    '.',
  ]);
  process.stderr.write(cruise.stderr);
  const { summary } = JSON.parse(cruise.stdout) as { summary?: { error?: unknown } };
  if (typeof summary?.error !== 'number') throw new Error('the report holds no count of errors');
  const shown = spawnSync('depcruise-fmt', ['--output-type', 'err-long', '-'], {
    input: cruise.stdout,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (shown.status !== 0) throw new Error('depcruise-fmt could not show the report');
  if (summary.error !== 0 || cruise.status !== 0) process.exitCode = 1;
} catch (error) {
  console.error(`boundaries: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
