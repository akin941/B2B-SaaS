import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ci, root, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'guard-'));

/** What the GitHub API stub answers for the pull request. */
interface Live {
  status?: number;
  body?: string;
  hang?: boolean;
  labels?: string[];
  sha?: string;
}
let live: Live = {};
let requests: { url: string | undefined; authorization: string | undefined }[] = [];
const server = createServer((request, response) => {
  requests.push({ url: request.url, authorization: request.headers.authorization });
  if (live.hang) return;
  response.statusCode = live.status ?? 200;
  const labels = (live.labels ?? ['owner-approved']).map((name) => ({ name }));
  response.end(live.body ?? JSON.stringify({ labels, head: { sha: live.sha } }));
});
let api = '';

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  api = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
beforeEach(() => {
  live = {};
  requests = [];
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Asynchronous, so that the stub above can answer while the child runs. */
function spawned(args: string[], env: Record<string, string>, cwd = root): Promise<Result> {
  return new Promise((done, failed) => {
    const [command = '', ...rest] = args;
    const child = spawn(command, rest, { cwd, env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.on('error', failed);
    child.on('close', (status) => {
      done({ status, stdout, stderr });
    });
  });
}

const SHA = 'a'.repeat(40);

/** The environment of a run that was triggered by the owner adding the label. */
function approval(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    PR_LABELS: '["owner-approved"]',
    EVENT_ACTION: 'labeled',
    EVENT_LABEL: 'owner-approved',
    HEAD_SHA: SHA,
    PR_NUMBER: '7',
    GITHUB_REPOSITORY: 'owner/repo',
    GITHUB_TOKEN: 'synthetic-token',
    GITHUB_API_URL: api,
    ...overrides,
  };
}

const critical = {
  critical: true,
  matches: [{ path: 'infra/a', pattern: 'infra/**' }],
};
const harmless = { critical: false, matches: [] };

function guard(classification: unknown, env: Record<string, string> = {}) {
  const file = join(scratch, 'classification.json');
  writeFileSync(file, JSON.stringify(classification));
  live.sha ??= SHA;
  return spawned([process.execPath, join(ci, 'promotion-guard.ts'), file], approval(env));
}

const unapproved = { PR_LABELS: '[]', EVENT_ACTION: 'synchronize', EVENT_LABEL: '' };

describe('promotion-guard decision', () => {
  it('fails a critical change without the label, and says why', async () => {
    const { status, stderr } = await guard(critical, unapproved);
    expect(status).toBe(1);
    expect(stderr).toContain('touches critical paths');
    expect(stderr).toContain('infra/a');
    expect(stderr).toContain('Only the repository owner may add the `owner-approved` label.');
    expect(requests).toEqual([]);
  });

  it('lists at most 20 matches', async () => {
    const matches = Array.from({ length: 25 }, (_, i) => ({
      path: `infra/f${String(i)}`,
      pattern: 'infra/**',
    }));
    const { stderr } = await guard({ critical: true, matches }, unapproved);
    expect(stderr.match(/^ {2}- /gm)).toHaveLength(20);
    expect(stderr).toContain('and 5 more');
  });

  it('passes the run that the approval itself triggered, after checking it live', async () => {
    const result = await guard(critical, { PR_LABELS: '["bug","owner-approved"]' });
    expect(result.status, result.stderr).toBe(0);
    expect(requests).toEqual([
      { url: '/repos/owner/repo/pulls/7', authorization: 'Bearer synthetic-token' },
    ]);
  });

  it('passes a change that is not critical without asking the API', async () => {
    expect((await guard(harmless, unapproved)).status).toBe(0);
    expect(requests).toEqual([]);
  });

  it.each<[string, Record<string, string>]>([
    ['a new push while the label is there', { EVENT_ACTION: 'synchronize', EVENT_LABEL: '' }],
    ['a reopen while the label is there', { EVENT_ACTION: 'reopened', EVENT_LABEL: '' }],
    ['the removal of a label', { EVENT_ACTION: 'unlabeled' }],
    ['another label being added', { EVENT_LABEL: 'bug' }],
    ['a label list without the label', { PR_LABELS: '["bug"]' }],
  ])('does not accept %s', async (_, env) => {
    expect((await guard(critical, env)).status).toBe(1);
  });

  it.each(['Owner-Approved', 'OWNER-APPROVED', ' owner-approved', 'owner-approved ', 'approved'])(
    'does not accept the label %j',
    async (label) => {
      live.labels = [label];
      const env = { PR_LABELS: JSON.stringify([label]), EVENT_LABEL: label };
      expect((await guard(critical, env)).status).toBe(1);
    },
  );

  it.each<[string, Live]>([
    ['the label is gone by now', { labels: ['bug'] }],
    ['the head commit has moved', { sha: 'b'.repeat(40) }],
    ['the API answers 403', { status: 403 }],
    ['the API answers 500', { status: 500 }],
    ['the API answers something else than JSON', { body: '<html>' }],
    ['the API answers an unexpected shape', { body: '{"labels":"owner-approved"}' }],
    ['the API answers null', { body: 'null' }],
  ])('refuses the approval when %s', async (_, answer) => {
    live = answer;
    const { status, stderr } = await guard(critical);
    expect(status).not.toBe(0);
    expect(stderr).toContain('promotion-guard');
    expect(requests).toHaveLength(1);
  });

  it('refuses the approval when the API does not answer in time', { timeout: 30000 }, async () => {
    live.hang = true;
    expect((await guard(critical)).status).not.toBe(0);
    expect(requests).toHaveLength(1);
  });

  it('refuses the approval when the API cannot be reached', async () => {
    expect((await guard(critical, { GITHUB_API_URL: 'http://127.0.0.1:1' })).status).not.toBe(0);
  });

  it.each(['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'PR_NUMBER', 'HEAD_SHA'])(
    'refuses the approval without %s',
    async (name) => {
      expect((await guard(critical, { [name]: '' })).status).not.toBe(0);
    },
  );

  it.each(['', 'owner-approved', '"owner-approved"', '{"owner-approved":true}', '[1]', 'null'])(
    'fails on the malformed labels input %j, even for a harmless change',
    async (labels) => {
      expect((await guard(harmless, { PR_LABELS: labels })).status).not.toBe(0);
    },
  );

  it('fails on a malformed classification', async () => {
    expect((await guard({})).status).not.toBe(0);
  });
});

interface Step {
  run?: string;
  env?: Record<string, string>;
}
const workflow = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, { steps: Step[] }>;
};
const steps = workflow.jobs['promotion-guard']?.steps ?? [];
/** The scripts the workflow really runs, taken from ci.yml. */
const decisionScripts = steps.filter((s) => s.env?.['PR_LABELS'] !== undefined).map((s) => s.run);
const reportScript = steps.find((s) => s.run?.includes('GITHUB_STEP_SUMMARY'))?.run;

/** A small repository holding the real scripts. */
function repository() {
  const dir = mkdtempSync(join(scratch, 'repo-'));
  let clock = 1_700_000_000;
  const git = (...args: string[]): string => {
    clock += 60;
    const date = `${String(clock)} +0000`;
    const result = run('git', args, {
      cwd: dir,
      env: {
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const write = (file: string, content: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const commit = (message: string): string => {
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const addScripts = (): void => {
    cpSync(ci, join(dir, 'scripts/ci'), {
      recursive: true,
      filter: (source) => !source.includes('__tests__'),
    });
    write('package.json', '{ "type": "module" }\n');
  };
  git('init', '--quiet', '--initial-branch=main');

  /** Checks out what GitHub checks out for a pull request: head merged into base. */
  const pullRequest = (base: string, head: string) => {
    git('checkout', '--quiet', '--detach', base);
    git('merge', '--quiet', '--no-ff', '-m', 'merge', head);
    const env = { BASE_SHA: base, HEAD_SHA: head };
    const execute = async (scripts: (string | undefined)[], extra: Record<string, string>) => {
      let result: Result = { status: null, stdout: '', stderr: '' };
      for (const script of scripts) {
        const previous = result.stderr;
        result = await spawned(
          ['bash', '-eo', 'pipefail', '-c', script ?? 'exit 99'],
          { ...approval(), ...env, ...extra },
          dir,
        );
        result.stderr = previous + result.stderr;
        if (result.status !== 0) break;
      }
      return result;
    };
    return {
      unlabelled: (extra: Record<string, string> = {}) =>
        execute(decisionScripts, { ...unapproved, ...extra }),
      approved: (extra: Record<string, string> = {}) => {
        live.sha ??= head;
        return execute(decisionScripts, { HEAD_SHA: head, ...extra });
      },
      report: async () => {
        const summary = join(dir, '.git/summary.md');
        writeFileSync(summary, '');
        const result = await execute([reportScript], { GITHUB_STEP_SUMMARY: summary });
        return { ...result, summary: readFileSync(summary, 'utf8') };
      },
    };
  };

  return { dir, git, write, commit, addScripts, pullRequest };
}

type Repository = ReturnType<typeof repository>;

/** One commit on the base and one on top of it. */
function change(
  edit: (repo: Repository) => void,
  prepareBase: (repo: Repository) => void = (repo) => {
    repo.addScripts();
  },
) {
  const repo = repository();
  prepareBase(repo);
  repo.write('packages/authz/a.ts', 'export const a = 1;\n');
  repo.write('modules/crm/b.ts', 'export const b = 1;\n');
  const base = repo.commit('base');
  edit(repo);
  const head = repo.commit('change');
  return { ...repo.pullRequest(base, head), repo, base, head };
}

const editAuthz = (repo: Repository): void => {
  repo.write('packages/authz/a.ts', 'export const a = 2;\n');
};
const editModule = (repo: Repository): void => {
  repo.write('modules/crm/b.ts', 'export const b = 2;\n');
};

describe('the promotion guard steps of ci.yml', () => {
  it('passes an ordinary change', async () => {
    const result = await change(editModule).unlabelled();
    expect(result.status, result.stderr).toBe(0);
  });

  it('fails a critical change until the owner labels it', async () => {
    const pr = change(editAuthz);
    expect((await pr.unlabelled()).status).toBe(1);
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('does not carry an approval over to a later commit', async () => {
    const pr = change(editAuthz);
    const env = { PR_LABELS: '["owner-approved"]' };
    expect((await pr.unlabelled(env)).status).toBe(1);
  });

  it('sees the old path of a file renamed out of a critical directory', async () => {
    const { status, stderr } = await change((repo) => {
      rmSync(join(repo.dir, 'packages/authz/a.ts'));
      repo.write('modules/crm/a.ts', 'export const a = 1;\n');
    }).unlabelled();
    expect(status).toBe(1);
    expect(stderr).toContain('packages/authz/a.ts');
  });

  it('sees a critical file whose name git would quote', async () => {
    const pr = change((repo) => {
      repo.write('packages/authz/ç "x".ts', 'export {};\n');
    });
    expect((await pr.unlabelled()).status).toBe(1);
  });

  it('sees what the merge changes when there are two merge bases', async () => {
    const repo = repository();
    repo.addScripts();
    repo.write('packages/authz/a.ts', 'export const a = "old";\n');
    repo.write('modules/crm/b.ts', 'export const b = 1;\n');
    repo.commit('start');
    repo.git('branch', 'next');
    repo.write('packages/authz/a.ts', 'export const a = "hotfix";\n');
    const hotfix = repo.commit('hotfix straight on main');
    repo.git('checkout', '--quiet', 'next');
    repo.write('modules/crm/b.ts', 'export const b = 2;\n');
    const work = repo.commit('work on next');
    repo.git('merge', '--quiet', '--no-ff', '-m', 'main back into next', hotfix);
    repo.git('checkout', '--quiet', 'main');
    repo.git('merge', '--quiet', '--no-ff', '-m', 'promotion', work);
    const base = repo.git('rev-parse', 'HEAD');
    repo.git('checkout', '--quiet', 'next');
    repo.write('packages/authz/a.ts', 'export const a = "old";\n');
    repo.write('modules/crm/b.ts', 'export const b = 3;\n');
    const head = repo.commit('revert the hotfix');
    expect(repo.git('merge-base', '--all', base, head).split('\n')).toHaveLength(2);

    const { status, stderr } = await repo.pullRequest(base, head).unlabelled();
    expect(readFileSync(join(repo.dir, 'packages/authz/a.ts'), 'utf8')).toContain('old');
    expect(status).toBe(1);
    expect(stderr).toContain('packages/authz/a.ts');
  });

  it('keeps applying the base rules to a change that empties the list of its own', async () => {
    const { status, stderr } = await change((repo) => {
      repo.write('scripts/ci/critical-paths.txt', 'nothing-here\n');
      editAuthz(repo);
    }).unlabelled();
    expect(status).toBe(1);
    expect(stderr).toContain('packages/authz/a.ts');
  });

  it.each([
    'scripts/ci/promotion-guard.ts',
    'scripts/ci/classify-critical.ts',
    'scripts/ci/run-promotion-guard.sh',
  ])('keeps applying the base guard to a change that replaces %s', async (file) => {
    const pr = change((repo) => {
      repo.write(file, file.endsWith('.sh') ? 'exit 0\n' : 'process.exitCode = 0;\n');
      editAuthz(repo);
    });
    expect((await pr.unlabelled()).status).not.toBe(0);
  });

  it.each([
    'classify-critical.ts',
    'critical-paths.txt',
    'promotion-guard.ts',
    'run-promotion-guard.sh',
  ])('requires the approval when the base has no %s', async (name) => {
    const pr = change(
      (repo) => {
        repo.addScripts();
        // The change empties its own list, so only the missing base copy can stop it.
        repo.write('scripts/ci/critical-paths.txt', 'nothing-here\n');
        editModule(repo);
      },
      (repo) => {
        repo.addScripts();
        // The base list flags nothing either, so no other rule can turn the run red.
        repo.write('scripts/ci/critical-paths.txt', 'nothing-here\n');
        rmSync(join(repo.dir, 'scripts/ci', name));
      },
    );
    expect((await pr.unlabelled()).status).toBe(1);
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('requires the approval for the first promotion, whose base has no scripts', async () => {
    const pr = change(
      (repo) => {
        repo.addScripts();
      },
      () => undefined,
    );
    expect((await pr.unlabelled()).status).toBe(1);
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('fails on an empty change', async () => {
    expect((await change(() => undefined).unlabelled()).status).not.toBe(0);
  });

  it.each(['', 'main', '0'.repeat(40)])('fails on the base commit %j', async (sha) => {
    expect((await change(editModule).unlabelled({ BASE_SHA: sha })).status).not.toBe(0);
  });

  it('fails when the checkout is not a merge commit', async () => {
    const pr = change(editModule);
    pr.repo.git('checkout', '--quiet', '--detach', pr.head);
    expect((await pr.unlabelled()).status).not.toBe(0);
  });

  it('fails when the merge commit does not contain the head commit', async () => {
    const pr = change(editModule);
    expect((await pr.unlabelled({ HEAD_SHA: pr.base })).status).not.toBe(0);
  });
});

describe('the critical-path report for other pull requests', () => {
  it('lists the matched paths in the job summary without failing', async () => {
    const { status, summary } = await change(editAuthz).report();
    expect(status).toBe(0);
    expect(summary).toContain('"critical":true');
    expect(summary).toContain('packages/authz/a.ts');
  });

  it('says that nothing is critical', async () => {
    const { status, summary } = await change(editModule).report();
    expect(status).toBe(0);
    expect(summary).toContain('"critical":false');
  });

  it('says so, without blocking, when it cannot classify', async () => {
    const pr = change((repo) => {
      repo.write('scripts/ci/critical-paths.txt', '');
    });
    const { status, summary } = await pr.report();
    expect(status).toBe(0);
    expect(summary).toContain('could not classify');
  });
});
