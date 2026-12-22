import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ci, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'guard-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const critical = {
  critical: true,
  matches: [{ path: 'infra/a', pattern: 'infra/**' }],
};
const harmless = { critical: false, matches: [] };

function guard(classification: unknown, labels: string) {
  const file = join(scratch, 'classification.json');
  writeFileSync(file, JSON.stringify(classification));
  return run(process.execPath, [join(ci, 'promotion-guard.ts'), file], {
    env: { PR_LABELS: labels },
  });
}

describe('promotion-guard decision', () => {
  it('fails a critical change without the label, and says why', () => {
    const { status, stderr } = guard(critical, '[]');
    expect(status).toBe(1);
    expect(stderr).toContain('touches critical paths');
    expect(stderr).toContain('infra/a');
    expect(stderr).toContain('Only the repository owner may add the `owner-approved` label.');
  });

  it('lists at most 20 matches', () => {
    const matches = Array.from({ length: 25 }, (_, i) => ({
      path: `infra/f${String(i)}`,
      pattern: 'infra/**',
    }));
    const { stderr } = guard({ critical: true, matches }, '[]');
    expect(stderr.match(/^ {2}- /gm)).toHaveLength(20);
    expect(stderr).toContain('and 5 more');
  });

  it('passes a critical change with the label owner-approved', () => {
    expect(guard(critical, '["bug","owner-approved"]').status).toBe(0);
  });

  it('passes a change that is not critical', () => {
    expect(guard(harmless, '[]').status).toBe(0);
  });

  it.each(['Owner-Approved', 'OWNER-APPROVED', ' owner-approved', 'owner-approved ', 'approved'])(
    'does not accept the label %j',
    (label) => {
      expect(guard(critical, JSON.stringify([label])).status).toBe(1);
    },
  );

  it.each(['', 'owner-approved', '"owner-approved"', '{"owner-approved":true}', '[1]', 'null'])(
    'fails on the malformed labels input %j, even for a harmless change',
    (labels) => {
      expect(guard(harmless, labels).status).not.toBe(0);
    },
  );

  it('fails on a malformed classification', () => {
    expect(guard({}, '["owner-approved"]').status).not.toBe(0);
  });
});

/** A small repository holding the real scripts, with one commit on the base and one on top. */
function repository(
  change: (write: (file: string, content: string) => void, dir: string) => void,
  options: { baseHasScripts?: boolean } = {},
) {
  const dir = mkdtempSync(join(scratch, 'repo-'));
  const git = (...args: string[]): string => {
    const result = run('git', args, {
      cwd: dir,
      env: {
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const write = (file: string, content: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const addScripts = (): void => {
    cpSync(ci, join(dir, 'scripts/ci'), {
      recursive: true,
      filter: (source) => !source.includes('__tests__'),
    });
    write('package.json', '{ "type": "module" }\n');
  };
  git('init', '--quiet');
  if (options.baseHasScripts ?? true) addScripts();
  write('packages/authz/a.ts', 'export const a = 1;\n');
  write('modules/crm/b.ts', 'export const b = 1;\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  if (!(options.baseHasScripts ?? true)) addScripts();
  change(write, dir);
  git('add', '-A');
  git('commit', '--quiet', '--allow-empty', '-m', 'change');
  const head = git('rev-parse', 'HEAD');
  return (labels = '[]', env: Record<string, string> = {}) =>
    run('bash', [join(dir, 'scripts/ci/run-promotion-guard.sh')], {
      cwd: dir,
      env: { BASE_SHA: base, HEAD_SHA: head, PR_LABELS: labels, ...env },
    });
}

describe('run-promotion-guard', () => {
  it('passes an ordinary change', () => {
    const guardRun = repository((write) => {
      write('modules/crm/b.ts', 'export const b = 2;\n');
    });
    expect(guardRun().status).toBe(0);
  });

  it('fails a critical change until it is labelled', () => {
    const guardRun = repository((write) => {
      write('packages/authz/a.ts', 'export const a = 2;\n');
    });
    expect(guardRun().status).toBe(1);
    expect(guardRun('["owner-approved"]').status).toBe(0);
  });

  it('sees the old path of a file renamed out of a critical directory', () => {
    const guardRun = repository((write, dir) => {
      rmSync(join(dir, 'packages/authz/a.ts'));
      write('modules/crm/a.ts', 'export const a = 1;\n');
    });
    const { status, stderr } = guardRun();
    expect(status).toBe(1);
    expect(stderr).toContain('packages/authz/a.ts');
  });

  it('sees a critical file whose name git would quote', () => {
    const guardRun = repository((write) => {
      write('packages/authz/ç "x".ts', 'export {};\n');
    });
    expect(guardRun().status).toBe(1);
  });

  it('keeps applying the base rules to a change that empties the list of its own', () => {
    const guardRun = repository((write) => {
      write('scripts/ci/critical-paths.txt', 'nothing-here\n');
      write('packages/authz/a.ts', 'export const a = 2;\n');
    });
    const { status, stderr } = guardRun();
    expect(status).toBe(1);
    expect(stderr).toContain('packages/authz/a.ts');
  });

  it('keeps applying the base decision to a change that rewrites the guard', () => {
    const guardRun = repository((write) => {
      write('scripts/ci/promotion-guard.ts', 'process.exitCode = 0;\n');
    });
    expect(guardRun().status).toBe(1);
  });

  it('judges the first promotion, whose base has no scripts, by the new rules', () => {
    const guardRun = repository(() => undefined, { baseHasScripts: false });
    expect(guardRun().status).toBe(1);
    expect(guardRun('["owner-approved"]').status).toBe(0);
  });

  it('fails on an empty change', () => {
    expect(repository(() => undefined)().status).not.toBe(0);
  });

  it.each(['', 'main', '0'.repeat(40)])('fails on the base commit %j', (sha) => {
    const guardRun = repository((write) => {
      write('modules/crm/b.ts', 'export const b = 2;\n');
    });
    expect(guardRun('[]', { BASE_SHA: sha }).status).not.toBe(0);
  });
});
