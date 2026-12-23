/** The record of a run, and the failed tasks it is made from. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Selection } from '../select-targets.ts';
import { record } from '../selection-record.ts';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, run } from './helpers.ts';

const targeted: Selection = {
  mode: 'targeted',
  reasons: [],
  changedPackages: ['crm'],
  selectedPackages: ['crm'],
  alwaysRun: ['leak-gate', 'authorization-tests', 'migration-check', 'root-tests'],
};

const green = { result: 'success' };
const red = { result: 'failure' };
const jobs = (changed: Parameters<typeof record>[3]) => ({
  typecheck: green,
  lint: green,
  boundaries: green,
  test: green,
  'ci-selftest': green,
  'db-tests': green,
  'db-leak': green,
  'db-check': green,
  ...changed,
});
const failedTest = (id: string, directory: string) => ({
  result: 'failure',
  outputs: { failed: JSON.stringify([{ id, directory }]) },
});
const escapeOf = (changed: Parameters<typeof record>[3], selection: Selection | undefined) =>
  record('pull_request', 'abc', selection, jobs(changed)).escape;

describe('selection record', () => {
  it.each<[string, Parameters<typeof record>[3], string]>([
    ['a green run', {}, 'no'],
    ['a selected package', { test: failedTest('crm#test', 'modules/crm') }, 'no'],
    ['another package', { test: failedTest('work#test', 'modules/work') }, 'yes'],
    ['an always-run package', { test: failedTest('authz#test', 'packages/authz') }, 'no'],
    ['the root tests', { test: failedTest('//#test:root', '') }, 'no'],
    ['the self-tests', { 'ci-selftest': red }, 'no'],
    ['the database tests', { 'db-tests': red }, 'no'],
    ['the leak gate', { 'db-leak': red }, 'no'],
    ['the migration check', { 'db-check': red }, 'no'],
    ['tests without named tasks', { test: red }, 'not-measurable'],
    ['tasks that are no list', { test: { ...red, outputs: { failed: 'x' } } }, 'not-measurable'],
    ['a typecheck failure', { typecheck: red }, 'not-measurable'],
    ['a skipped job', { test: { result: 'skipped' } }, 'not-measurable'],
    [
      'an unselected test next to a lint failure',
      { lint: red, test: failedTest('work#test', 'modules/work') },
      'yes',
    ],
  ])('%s: escape %s', (_, changed, escape) => {
    expect(escapeOf(changed, targeted)).toBe(escape);
  });

  it('a full selection has no escape, a missing one cannot be measured', () => {
    const changed = { test: failedTest('work#test', 'modules/work') };
    expect(escapeOf(changed, { ...targeted, mode: 'full' })).toBe('no');
    expect(escapeOf({}, undefined)).toBe('not-measurable');
  });

  it('takes the result of the root self-tests from the job that runs them', () => {
    const uncovered = { ...targeted, alwaysRun: [] };
    expect(escapeOf({ 'ci-selftest': red }, uncovered)).toBe('yes');
    expect(escapeOf({ 'ci-selftest': green }, uncovered)).toBe('no');
    const both = jobs({ 'ci-selftest': red, test: failedTest('crm#test', 'modules/crm') });
    expect(record('pull_request', 'abc', targeted, both).failedPackages).toEqual([
      'crm#test',
      '//#test:root',
    ]);
    // Naming the self-tests does not stand in for the tasks the package tests did not name.
    expect(escapeOf({ 'ci-selftest': red, test: red }, targeted)).toBe('not-measurable');
  });

  const repo = repository();
  const scratch = mkdtempSync(join(tmpdir(), 'record-'));
  afterAll(() => {
    repo.remove();
    rmSync(scratch, { recursive: true, force: true });
  });
  const base = repo.commit({
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n  - modules/*\n  - poc/*\n',
    'modules/crm/package.json': '{"name":"crm"}',
    'modules/work/package.json': '{"name":"work"}',
  });
  const head = repo.commit({ 'modules/crm/src/x.ts': 'export {};\n' });

  function script(env: Record<string, string>) {
    const out = join(scratch, 'record.json');
    rmSync(out, { force: true });
    const result = run(process.execPath, [join(ci, 'selection-record.ts'), '--out', out], {
      cwd: repo.dir,
      env: { ...NEUTRAL, GITHUB_STEP_SUMMARY: '', GITHUB_SHA: 'pushed', ...env },
    });
    expect(result.status).toBe(0);
    return result;
  }
  const pullRequest = {
    GITHUB_EVENT_NAME: 'pull_request',
    BASE_SHA: base,
    HEAD_SHA: head,
    PR_LABELS: '[]',
  };

  it('writes the record of a pull request', () => {
    const result = script({
      ...pullRequest,
      NEEDS_JSON: JSON.stringify(jobs({ test: failedTest('work#test', 'modules/work') })),
    });
    const written = readFileSync(join(scratch, 'record.json'), 'utf8');
    expect(written).toBe(result.stdout);
    expect(JSON.parse(written)).toEqual({
      event: 'pull_request',
      head,
      mode: 'targeted',
      rules: [],
      selectedPackages: ['crm'],
      failedJobs: ['test'],
      failedPackages: ['work#test'],
      escape: 'yes',
    });
  });

  it.each([
    ['a push', { GITHUB_EVENT_NAME: 'push', NEEDS_JSON: '{}' }],
    ['a selection that fails', { ...pullRequest, BASE_SHA: 'nope', NEEDS_JSON: '{}' }],
  ])('still writes one, and passes, for %s', (_, env) => {
    expect(JSON.parse(script(env).stdout)).toMatchObject({
      mode: 'unknown',
      escape: 'not-measurable',
    });
  });

  it('passes even when there is nothing it can read', () => {
    expect(script({ ...pullRequest, NEEDS_JSON: '{' }).stderr).toContain('selection-record:');
  });

  it('names the failed tasks of the turbo summary', () => {
    mkdirSync(join(scratch, '.turbo/runs'), { recursive: true });
    const tasks = [
      { taskId: 'crm#test', directory: 'modules/crm', execution: { exitCode: 0 } },
      { taskId: 'work#test', directory: 'modules/work', execution: { exitCode: 137 } },
      { taskId: '//#test:root' },
    ];
    writeFileSync(join(scratch, '.turbo/runs/a.json'), JSON.stringify({ tasks }));
    const output = join(scratch, 'output');
    writeFileSync(output, '');
    const names = () =>
      run(process.execPath, [join(ci, 'failed-tasks.ts')], {
        cwd: scratch,
        env: { GITHUB_OUTPUT: output },
      });
    expect(names().status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(
      'failed=[{"id":"work#test","directory":"modules/work"},{"id":"//#test:root","directory":""}]\n',
    );
    writeFileSync(join(scratch, '.turbo/runs/a.json'), '{');
    expect(names().status).toBe(0);
  });
});
