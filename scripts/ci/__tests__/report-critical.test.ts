/** Runs the real report-critical.sh on the merge commit a pull request run checks out. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, run } from './helpers.ts';

const SCRIPTS = ['classify-critical.ts', 'report-critical.sh'];
let made: ReturnType<typeof repository>;
afterEach(() => {
  made.remove();
});

/** The report for a pull request that changes `files` on a base with the given list. */
function report(files: Record<string, string>, baseList: string | null = 'secret/**\n') {
  made = repository();
  const own = Object.fromEntries(
    SCRIPTS.map((name) => [`scripts/ci/${name}`, readFileSync(join(ci, name), 'utf8')]),
  );
  const base = made.commit({
    ...own,
    'package.json': '{ "type": "module" }',
    ...(baseList === null ? {} : { 'scripts/ci/critical-paths.txt': baseList }),
  });
  made.git('checkout', '--quiet', '-b', 'pr');
  made.commit(files);
  made.git('checkout', '--quiet', 'work');
  made.git('merge', '--quiet', '--no-ff', 'pr');
  const result = run('bash', ['scripts/ci/report-critical.sh'], {
    cwd: made.dir,
    env: { ...NEUTRAL, BASE_SHA: base },
  });
  expect(result.status).toBe(0);
  const line = result.stdout.split('\n').find((text) => text.startsWith('{'));
  return {
    output: result.stdout,
    result: line === undefined ? undefined : (JSON.parse(line) as { critical: boolean }),
  };
}

describe('critical path report', () => {
  it('reports a path of the base list although the pull request emptied the list', () => {
    const { result } = report({
      'scripts/ci/critical-paths.txt': 'nothing/**\n',
      'secret/a.txt': 'x\n',
    });
    expect(result).toMatchObject({ critical: true, matches: [{ path: 'secret/a.txt' }] });
  });

  it('reports a path that only the list of the pull request has', () => {
    const { result } = report({
      'scripts/ci/critical-paths.txt': 'new/**\n',
      'new/a.txt': 'x\n',
    });
    expect(result?.critical).toBe(true);
  });

  it('says not critical when neither list matches', () => {
    expect(report({ 'docs/a.txt': 'x\n' }).result).toEqual({ critical: false, matches: [] });
  });

  it.each<[string, Record<string, string>, string | null]>([
    ['the base has no list', { 'docs/a.txt': 'x\n' }, null],
    ['the pull request breaks the list', { 'scripts/ci/critical-paths.txt': '# none\n' }, 'a\n'],
  ])('says to treat it as critical when %s', (_, files, list) => {
    const { output, result } = report(files, list);
    expect(result).toBeUndefined();
    expect(output).toContain('could not classify this change: treat it as critical');
  });
});
