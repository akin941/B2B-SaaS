/**
 * Git helpers of the supply-chain gates, and the choice of what a run compares.
 * A missing ref or a shallow clone is an error: it must never read as "nothing changed".
 */
import { spawnSync } from 'node:child_process';

export type Range =
  { kind: 'range'; base: string; head: string } | { kind: 'history'; head: string };

export function git(args: string[], input?: string): Buffer {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    input,
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr).trim()}`);
  }
  return result.stdout;
}

/** NUL-terminated output of a `-z` command. */
export function gitList(args: string[]): string[] {
  return git(args)
    .toString('utf8')
    .split('\0')
    .filter((item) => item !== '');
}

function commit(ref: string): string | undefined {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function required(ref: string): string {
  const found = commit(ref);
  if (found === undefined) throw new Error(`no such commit: ${JSON.stringify(ref)}`);
  return found;
}

/**
 * --base and --head when given; else the pull request of the CI run; else, on a push to the
 * integration or release branch, the whole history (it covers the squash commit message that no
 * pull request run has seen); else from the merge base with the integration branch. Without one,
 * the whole history: a superset is safe.
 */
export function resolveRange(base?: string, head?: string): Range {
  if (git(['rev-parse', '--is-shallow-repository']).toString().trim() !== 'false') {
    throw new Error('the repository is shallow; fetch the full history');
  }
  if (base !== undefined || head !== undefined) {
    if (!base || !head) throw new Error('--base and --head must be given together');
    return { kind: 'range', base: required(base), head: required(head) };
  }
  const env = process.env;
  if (env['GITHUB_EVENT_NAME'] === 'pull_request') {
    if (!env['BASE_SHA'] || !env['HEAD_SHA']) throw new Error('BASE_SHA and HEAD_SHA are not set');
    return { kind: 'range', base: required(env['BASE_SHA']), head: required(env['HEAD_SHA']) };
  }
  const tip = required('HEAD');
  if (/^refs\/heads\/(next|main)$/.test(env['GITHUB_REF'] ?? '')) {
    return { kind: 'history', head: tip };
  }
  for (const ref of ['refs/remotes/origin/next', 'refs/heads/next']) {
    if (commit(ref) === undefined) continue;
    const mergeBase = git(['merge-base', ref, tip]).toString().trim();
    return { kind: 'range', base: mergeBase, head: tip };
  }
  return { kind: 'history', head: tip };
}

/**
 * On a push, the commit the branch pointed to before it, when the clone has it: what is between it
 * and the new head is read as well.
 */
export function replacedBy(head: string): Range | undefined {
  const before = process.env['BEFORE_SHA'] ?? '';
  if (process.env['GITHUB_EVENT_NAME'] !== 'push' || /^0*$/.test(before)) return undefined;
  const base = commit(before);
  return base === undefined ? undefined : { kind: 'range', base, head };
}

export function commitsOf(range: Range): string[] {
  const spec = range.kind === 'range' ? `${range.base}..${range.head}` : range.head;
  return git(['rev-list', spec]).toString().split('\n').filter(Boolean);
}

export function describeRange(range: Range): string {
  return range.kind === 'range'
    ? `${range.base.slice(0, 10)}..${range.head.slice(0, 10)}`
    : `all history of ${range.head.slice(0, 10)}`;
}
