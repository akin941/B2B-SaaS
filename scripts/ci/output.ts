/**
 * Reads what a command prints. Node keeps one megabyte by default and cuts the rest, which a
 * growing repository passes one day: the limit is set here, and a cut read is named as such, not
 * left to fail as a half-read answer.
 */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';

export const OUTPUT_LIMIT = 256 * 1024 * 1024;

export interface Output {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Throws unless the command ran and all it printed was read; its status is the caller's. */
export function readOutput(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions = {},
): Output {
  const limit = options.maxBuffer ?? OUTPUT_LIMIT;
  // A stream that `stdio` sends elsewhere is null, whatever the types say.
  const run: Omit<Output, 'stdout' | 'stderr'> & {
    stdout: string | null;
    stderr: string | null;
    error?: Error;
  } = spawnSync(command, args, { ...options, encoding: 'utf8', maxBuffer: limit });
  const { status, stdout, stderr, error } = run;
  if (error !== undefined) {
    const call = [command, ...args].join(' ');
    throw new Error(
      (error as NodeJS.ErrnoException).code === 'ENOBUFS'
        ? `output of "${call}" was cut: more than ${String(limit)} bytes`
        : `could not run "${call}": ${error.message}`,
    );
  }
  return { status, stdout: stdout ?? '', stderr: stderr ?? '' };
}

/** What a command that must succeed printed. */
export function outputOf(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions = {},
): string {
  const { status, stdout, stderr } = readOutput(command, args, options);
  if (status !== 0) {
    throw new Error(`"${[command, ...args].join(' ')}" failed (exit ${String(status)}): ${stderr}`);
  }
  return stdout;
}
