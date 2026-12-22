/** Reads migration files of another commit. Anything unreadable is an error, never "no files". */
import { execFileSync } from 'node:child_process';

export class GitError extends Error {
  override readonly name = 'GitError';
}

/** A migration file of a package or module, as a path relative to the repository root. */
export const MIGRATION_PATH = /^(packages|modules)\/[^/]+\/migrations\/.+$/;

function git(repository: string, args: string[]): Buffer {
  try {
    return execFileSync('git', ['-C', repository, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String((error as { stderr?: Buffer }).stderr ?? '').trim();
    throw new GitError(`git ${args.join(' ')} failed${stderr === '' ? '' : `: ${stderr}`}`);
  }
}

const line = (repository: string, args: string[]): string =>
  git(repository, args).toString('utf8').trim();

function migrationsAt(repository: string, commit: string): Map<string, Buffer> {
  const listing = git(repository, ['ls-tree', '-r', '-z', '--full-tree', commit]);
  const files = new Map<string, Buffer>();
  for (const entry of listing.toString('utf8').split('\0')) {
    const [meta = '', path = ''] = entry.split('\t');
    const [mode = '', , object = ''] = meta.split(' ');
    // A link (or a submodule) where a directory should be would hide the files behind it.
    const link = mode === '120000' && /^(packages|modules)(\/[^/]+){0,2}$/.test(path);
    if (link || /^(packages|modules)\/[^/]+\/migrations$/.test(path)) {
      throw new GitError(`Not a directory at ${commit}: ${path}`);
    }
    if (!MIGRATION_PATH.test(path) || path.endsWith('/.gitkeep')) continue;
    if (!mode.startsWith('100')) throw new GitError(`Not a regular file at ${commit}: ${path}`);
    files.set(path, git(repository, ['cat-file', 'blob', object]));
  }
  return files;
}

export interface Base {
  mergeBase: string;
  /** The commit under check; the files may differ from it while they are being written. */
  head: string;
  /** Migrations of the previous version: the merge base with the target branch. */
  previous: Map<string, Buffer>;
  /** Migrations of the target branch now: new files must be later than these too. */
  tip: Map<string, Buffer>;
}

export function readBase(repository: string, ref: string): Base {
  if (line(repository, ['rev-parse', '--is-shallow-repository']) !== 'false') {
    throw new GitError('The repository is shallow; fetch the full history (fetch-depth: 0)');
  }
  const tip = line(repository, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
  const mergeBase = line(repository, ['merge-base', 'HEAD', tip]);
  return {
    mergeBase,
    head: line(repository, ['rev-parse', 'HEAD']),
    previous: migrationsAt(repository, mergeBase),
    tip: migrationsAt(repository, tip),
  };
}
