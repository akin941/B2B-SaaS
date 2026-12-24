import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { OUTPUT_LIMIT } from '../output.ts';

export const root = resolve(import.meta.dirname, '../../..');
export const ci = join(root, 'scripts/ci');

export function run(
  command: string,
  args: string[],
  options: { input?: string; env?: Record<string, string>; cwd?: string; timeout?: number } = {},
): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: OUTPUT_LIMIT,
    cwd: options.cwd ?? root,
    input: options.input ?? '',
    env: { ...process.env, ...options.env },
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  });
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') {
    throw new Error(`output of "${command}" was cut: more than ${String(OUTPUT_LIMIT)} bytes`);
  }
  return { status, stdout, stderr };
}
