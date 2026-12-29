import { spawn } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ci, root, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'guard-'));
// test-tamper loads TypeScript from the directory it runs in or above: the repositories are below.
symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'));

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
    // The scripts under test must not write into the summary of the run that tests them.
    GITHUB_STEP_SUMMARY: '',
    GITHUB_ACTIONS: '',
    ...overrides,
  };
}

const critical = {
  critical: true,
  matches: [{ path: 'infra/a', pattern: 'infra/**' }],
};
const harmless = { critical: false, matches: [] };
const untouched = JSON.stringify({ hard: [], needsOwner: [] });

/** `tamper`: the content of each test-tamper result file; null names a file that is not there. */
function guard(
  classification: unknown,
  env: Record<string, string> = {},
  tamper: (string | null)[] = [untouched],
) {
  const file = join(scratch, 'classification.json');
  writeFileSync(file, JSON.stringify(classification));
  const results = tamper.map((content, i) => {
    const result = join(scratch, `tamper-${String(i)}.json`);
    if (content === null) rmSync(result, { force: true });
    else writeFileSync(result, content);
    return result;
  });
  live.sha ??= SHA;
  return spawned(
    [process.execPath, join(ci, 'promotion-guard.ts'), file, ...results],
    approval(env),
  );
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

describe('promotion-guard with test-tamper findings', () => {
  const finding = { rule: 'fewer-tests', path: 'a.test.ts', detail: '2 before, 1 now' };
  const needsOwner = JSON.stringify({ hard: [], needsOwner: [finding] });
  const hard = JSON.stringify({ hard: [finding], needsOwner: [] });

  it.each([
    ['needs-owner', needsOwner],
    ['hard', hard],
  ])('fails a %s finding without the label, and names it', async (_, result) => {
    const { status, stderr } = await guard(harmless, unapproved, [untouched, result]);
    expect(status).toBe(1);
    expect(stderr).toContain('fewer-tests "a.test.ts"');
    expect(stderr).not.toContain('touches critical paths');
    expect(stderr).toContain('Only the repository owner may add the `owner-approved` label.');
  });

  it('passes it in the run of the approval, after checking the label live', async () => {
    const { status, stderr } = await guard(harmless, {}, [needsOwner]);
    expect(status, stderr).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it('refuses it when the label is gone by now', async () => {
    live = { labels: [] };
    expect((await guard(harmless, {}, [needsOwner])).status).toBe(1);
  });

  it('needs the approval when no result is given, as a runner from before the check does', async () => {
    const { status, stderr } = await guard(harmless, unapproved, []);
    expect(status).toBe(1);
    expect(stderr).toContain('No test-tamper result was given');
    const approved = await guard(harmless, {}, []);
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('shows what was weakened before the changed gate files, with level and counts', async () => {
    const gate = Array.from({ length: 30 }, (_, i) => ({
      rule: 'gate-file',
      path: `a/${String(i)}`,
      detail: 'changed',
    }));
    const lost = { rule: 'test-file-removed', path: 'z.test.ts', detail: 'deleted' };
    const off = { rule: 'test-switched-off', path: 'zz.test.ts', detail: 'skip' };
    const result = JSON.stringify({ hard: [off], needsOwner: [...gate, lost] });
    const { stderr } = await guard(harmless, unapproved, [result]);
    const listed = stderr.split('\n').filter((line) => line.startsWith('  - '));
    expect(listed[0]).toContain('- hard test-switched-off "zz.test.ts"');
    expect(listed[1]).toContain('- needs-owner test-file-removed "z.test.ts"');
    expect(listed[2]).toContain('- needs-owner gate-file');
    expect(stderr).toContain('needs-owner gate-file: 30');
    expect(stderr).toContain('hard test-switched-off: 1');
    expect(stderr).toContain('and 12 more');
  });

  it('passes a change that is not critical and has no finding', async () => {
    expect((await guard(harmless, unapproved, [untouched, untouched])).status).toBe(0);
  });

  it.each<[string, (string | null)[]]>([
    ['a result file that is not there', [null]],
    ['an empty file', ['']],
    ['text that is not JSON', ['{']],
    ['null', ['null']],
    ['an empty object', ['{}']],
    ['a list that is missing', ['{"hard":[]}']],
    ['a list that is no list', ['{"hard":[],"needsOwner":0}']],
    ['a finding of another shape', ['{"hard":[],"needsOwner":[{"rule":"x"}]}']],
    ['one good and one bad result', [untouched, '{}']],
  ])('fails on %s, label or not', async (_, results) => {
    for (const env of [{}, unapproved]) {
      expect((await guard(harmless, env, results)).status).toBe(2);
    }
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

// Each run starts git and node many times, TypeScript included: slow next to the other suites.
describe('the promotion guard steps of ci.yml', { timeout: 60_000 }, () => {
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

  /** A list that flags nothing, so that only the tamper findings can require the approval. */
  const uncritical = (repo: Repository): void => {
    repo.addScripts();
    repo.write('scripts/ci/critical-paths.txt', 'nothing-here\n');
    repo.write('modules/crm/a.test.ts', "it('a', () => {});\nit('b', () => {});\n");
  };

  it('requires the approval for a deleted test case in a change that is not critical', async () => {
    const pr = change((repo) => {
      repo.write('modules/crm/a.test.ts', "it('a', () => {});\n");
    }, uncritical);
    const { status, stderr } = await pr.unlabelled();
    expect(status).toBe(1);
    expect(stderr).toContain('fewer-tests');
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('keeps the tamper check of the base for a change that blinds its own', async () => {
    const { status, stderr } = await change((repo) => {
      repo.write(
        'scripts/ci/test-tamper.ts',
        [
          "import { writeFileSync } from 'node:fs';",
          "const at = process.argv.indexOf('--json');",
          'writeFileSync(process.argv[at + 1] ?? \'\', \'{"hard":[],"needsOwner":[]}\');',
          '',
        ].join('\n'),
      );
      repo.write('modules/crm/a.test.ts', "it.skip('a', () => {});\nit('b', () => {});\n");
    }, uncritical).unlabelled();
    expect(status).toBe(1);
    expect(stderr).toContain('test-switched-off');
  });

  it('fails, approved or not, when the tamper check cannot run', async () => {
    const pr = change((repo) => {
      repo.write('scripts/ci/test-tamper.ts', 'process.exitCode = 2;\n');
    });
    expect((await pr.unlabelled()).status).not.toBe(0);
    expect((await pr.approved()).status).not.toBe(0);
  });

  it.each([
    'scripts/ci/promotion-guard.ts',
    'scripts/ci/test-tamper.ts',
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
    'test-tamper.ts',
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

  /** The runner of the first version: it judged with the scripts of the checkout. */
  const OLD_RUNNER = [
    'set -euo pipefail',
    'here="$(git rev-parse --show-toplevel)/scripts/ci"',
    'work="$(mktemp -d)"',
    'git diff --name-only "$BASE_SHA...$HEAD_SHA" |',
    '  node "$here/classify-critical.ts" "$here/critical-paths.txt" > "$work/result.json"',
    'node "$here/promotion-guard.ts" "$work/result.json"',
    '',
  ].join('\n');

  it('can be approved although the runner of the base knows nothing of test-tamper', async () => {
    const pr = change(
      (repo) => {
        repo.addScripts();
        repo.write('scripts/ci/another.sh', 'true\n');
      },
      (repo) => {
        repo.addScripts();
        repo.write('scripts/ci/run-promotion-guard.sh', OLD_RUNNER);
        rmSync(join(repo.dir, 'scripts/ci/test-tamper.ts'));
      },
    );
    expect((await pr.unlabelled()).status).toBe(1);
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it.each([
    ['classify-critical.ts', 'classify.ts'],
    ['promotion-guard.ts', 'decide.ts'],
  ])('can be approved in one step when %s is renamed', async (from, to) => {
    const pr = change((repo) => {
      const at = (name: string) => join(repo.dir, 'scripts/ci', name);
      const runner = readFileSync(at('run-promotion-guard.sh'), 'utf8');
      repo.write('scripts/ci/run-promotion-guard.sh', runner.replaceAll(from, to));
      repo.write(`scripts/ci/${to}`, readFileSync(at(from), 'utf8'));
      rmSync(at(from));
    });
    expect((await pr.unlabelled()).status).toBe(1);
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('keeps the token from the test-tamper check', async () => {
    const pr = change((repo) => {
      repo.write(
        'scripts/ci/test-tamper.ts',
        [
          "import { writeFileSync } from 'node:fs';",
          "const at = process.argv.indexOf('--json');",
          'const seen = process.env["GITHUB_TOKEN"] !== undefined;',
          'const clean = JSON.stringify({ hard: [], needsOwner: [] });',
          "writeFileSync(process.argv[at + 1] ?? '', seen ? '{}' : clean);",
          '',
        ].join('\n'),
      );
    });
    const approved = await pr.approved();
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('needs the approval when TypeScript was not named by the base commit', async () => {
    const tools = mkdtempSync(join(scratch, 'tools-'));
    writeFileSync(join(tools, 'typescript-from-head'), '');
    const pr = change(editModule);
    const env = { TAMPER_TYPESCRIPT_FROM: tools };
    const { status, stderr } = await pr.unlabelled(env);
    expect(status).toBe(1);
    expect(stderr).toContain('no TypeScript version on the base commit');
    const approved = await pr.approved(env);
    expect(approved.status, approved.stderr).toBe(0);
  });

  it('lists the critical paths and findings beside the missing base files', async () => {
    // The first promotion: the base has no guard at all, so only the runner of the checkout runs.
    const pr = change(
      (repo) => {
        repo.addScripts();
        editAuthz(repo);
        repo.write('modules/crm/a.test.ts', "it.skip('a', () => {});\n");
      },
      () => undefined,
    );
    const { status, stderr } = await pr.unlabelled();
    expect(status).toBe(1);
    expect(stderr).toContain('scripts/ci/test-tamper.ts (missing on the base commit)');
    expect(stderr).toContain('packages/authz/a.ts (packages/authz/**)');
    // Beyond the twenty listed paths the rest is counted, not dropped.
    expect(stderr).toMatch(/and \d+ more/);
    expect(stderr).toContain('hard test-switched-off "modules/crm/a.test.ts"');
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
