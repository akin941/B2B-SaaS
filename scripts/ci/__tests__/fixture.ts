/** Throwaway git repositories for the gates that read history. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from './helpers.ts';

/** Variables of the surrounding CI run or shell that the scripts under test would act on. */
export const NEUTRAL = {
  GITHUB_EVENT_NAME: '',
  GITHUB_REF: '',
  BASE_SHA: '',
  HEAD_SHA: '',
  BEFORE_SHA: '',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
};

export function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'repo-'));
  const git = (...args: string[]): string => {
    const result = run('git', args, { cwd: dir, env: NEUTRAL });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (file: string, content: string | Buffer): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  /** Writes the files (null deletes) and commits everything; returns the commit. */
  const commit = (files: Record<string, string | Buffer | null>, message = 'change'): string => {
    for (const [file, content] of Object.entries(files)) {
      if (content === null) rmSync(join(dir, file));
      else write(file, content);
    }
    git('add', '--all', '--force');
    git('commit', '--quiet', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--initial-branch=work');
  return {
    dir,
    git,
    write,
    commit,
    remove: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
