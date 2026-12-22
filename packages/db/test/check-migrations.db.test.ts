/**
 * `pnpm db:check` itself, against a throwaway git repository built from the fixtures: every kind
 * of incompatible change is red and names the object, the additive one is green.
 */
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../../scripts/ci/check-migrations/main.ts');
const fixtures = resolve(import.meta.dirname, 'fixtures/check');
const temporary = mkdtempSync(join(tmpdir(), 'check-'));
afterAll(() => {
  rmSync(temporary, { recursive: true, force: true });
});

const MIGRATIONS = 'packages/demo/migrations';
const BASE = `${MIGRATIONS}/20260101000000_base.sql`;
const NEW = `${MIGRATIONS}/20260201000000_change.sql`;

let count = 0;

function git(repository: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid'];
  return execFileSync('git', ['-C', repository, ...identity, ...args], { encoding: 'utf8' }).trim();
}

function commit(repository: string): void {
  git(repository, 'add', '--all');
  git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'fixture');
}

function write(repository: string, path: string, content: string): void {
  mkdirSync(dirname(join(repository, path)), { recursive: true });
  writeFileSync(join(repository, path), content);
}

/** A repository whose branch `target` holds the base migration, checked out on `change`. */
function repository(change?: string): string {
  const directory = join(temporary, String(count++));
  mkdirSync(join(directory, MIGRATIONS), { recursive: true });
  cpSync(join(fixtures, 'base'), join(directory, MIGRATIONS), { recursive: true });
  execFileSync('git', ['init', '--quiet', '--initial-branch=target', directory]);
  commit(directory);
  git(directory, 'switch', '--quiet', '--create', 'change');
  if (change !== undefined) {
    cpSync(join(fixtures, change), join(directory, MIGRATIONS), { recursive: true });
    commit(directory);
  }
  return directory;
}

function check(directory: string, ...args: string[]): Promise<{ status: number; output: string }> {
  const base = args.length > 0 ? args : ['--base', 'target'];
  return new Promise((done) => {
    execFile(
      process.execPath,
      [script, '--repo', directory, ...base],
      { encoding: 'utf8' },
      (error, stdout, stderr) => {
        const status = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        done({ status, output: `${stdout}${stderr}` });
      },
    );
  });
}

const problems = (output: string) =>
  output
    .split('\n')
    .filter((line) => line.startsWith('db:check: problem: '))
    .map((line) => line.slice('db:check: problem: '.length));

describe('db:check finds what would break the previous version', () => {
  it.each<[string, string[]]>([
    ['drop-table', ['dropped or renamed table app.category']],
    ['rename-table', ['dropped or renamed table app.category']],
    ['recreate-table', ['dropped or renamed table app.category']],
    ['drop-column', ['dropped or renamed column app.item.note']],
    ['rename-column', ['dropped or renamed column app.item.note']],
    ['swap-column', ['dropped or renamed column app.item.note']],
    ['drop-view', ['dropped or renamed view report.item_label']],
    ['rename-view-column', ['dropped or renamed column report.item_label.label']],
    ['drop-function', ['dropped or renamed function app.item_code(integer)']],
    ['rename-function', ['dropped or renamed function app.item_code(integer)']],
    ['column-type', ['changed type of column app.item.note: text to character varying(20)']],
    ['set-not-null', ['column app.item.note became NOT NULL']],
    ['set-not-null-not-valid', ['column app.item.note became NOT NULL']],
    ['required-generated-column', ['new NOT NULL column without a default: app.item.extra']],
    ['unique-generated-column', ['new UNIQUE constraint item_extra_key on app.item']],
    ['required-column', ['new NOT NULL column without a default: app.item.extra']],
    ['required-column-null-default', ['new NOT NULL column without a default: app.item.extra']],
    ['drop-default', ['NOT NULL column app.item.code lost its default']],
    ['check', ['new CHECK constraint item_label_short on app.item']],
    ['check-requires-new-column', ['new CHECK constraint item_extra_set on app.item']],
    ['check-without-column', ['new CHECK constraint item_closed on app.item']],
    ['unique', ['new UNIQUE constraint item_label_key on app.item']],
    ['unique-index', ['new unique index item_label_once on app.item']],
    ['unique-new-column-with-default', ['new UNIQUE constraint item_extra_key on app.item']],
    ['foreign-key', ['new foreign key item_category_fk on app.item']],
    ['revoke-table', ['privilege revoked: app_runtime DELETE app.item']],
    ['revoke-column', ['privilege revoked: app_runtime UPDATE app.item.note']],
    ['revoke-function', ['privilege revoked: app_runtime EXECUTE app.item_code(integer)']],
    ['revoke-schema', ['privilege revoked: app_runtime USAGE schema report']],
    ['drop-unique-index', ['dropped unique index item_code_once on app.item']],
    ['remove-enum-value', ["removed value 'draft' of enum app.item_kind"]],
    ['domain-constraint', ['new constraint on domain app.short_text, which existing columns use']],
    ['change-policy', ['dropped or changed policy item_all on app.item']],
    ['switch-on-rls', ['row-level security switched on for app.category']],
    [
      'blocked-function-default',
      ['default of app.item calls app.next_code, which app_runtime may not execute'],
    ],
    ['split-not-null', ['new NOT NULL column without a default: app.item.extra']],
    [
      'view',
      [
        'view app.item_view is not allowed: it needs security_invoker = true and an entry in allowed-views.txt',
      ],
    ],
    [
      'invoker-view',
      [
        'view app.item_view is not allowed: it needs security_invoker = true and an entry in allowed-views.txt',
      ],
    ],
    ['materialized-view', ['materialized view app.item_total is not allowed in schema app']],
  ])('%s is red', async (name, expected) => {
    const { status, output } = await check(repository(name));
    expect(problems(output), output).toEqual(expect.arrayContaining(expected));
    expect(status, output).toBe(1);
  });

  it('a new table and nullable columns with their own constraints are green on both paths', async () => {
    const { status, output } = await check(repository('additive'));
    expect(problems(output), output).toEqual([]);
    expect(output).toContain('db:check: passed (2 migration(s), 1 new)');
    expect(status).toBe(0);
  });

  it('is green when nothing changed', async () => {
    const { status, output } = await check(repository());
    expect(output).toContain('db:check: passed (1 migration(s), 0 new)');
    expect(status).toBe(0);
  });

  it('accepts a security_invoker view only when it is listed', async () => {
    const directory = repository('invoker-view');
    write(directory, 'scripts/ci/check-migrations/allowed-views.txt', 'app.item_view\n');
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('refuses a listed view that does not run as its caller', async () => {
    const directory = repository('view');
    write(directory, 'scripts/ci/check-migrations/allowed-views.txt', 'app.item_view\n');
    expect((await check(directory)).status).toBe(1);
  });

  it('reports transaction control as a failure from zero and from the previous version', async () => {
    const { status, output } = await check(repository('transaction-control'));
    expect(output).toContain('problem: from zero: migration 20260201000000_change.sql failed');
    expect(output).toContain('problem: from the previous version: migration 20260201000000');
    expect(status).toBe(1);
  });
});

describe('db:check contract phase', () => {
  it('accepts an annotated finding and prints it', async () => {
    const { status, output } = await check(repository('contract'));
    expect(output).toContain(
      `db:check: accepted: dropped or renamed column app.item.note (${NEW}: ` +
        '20260101000000_base.sql -- no release reads the note any more)',
    );
    expect(status, output).toBe(0);
  });

  it('is red when the annotation names a file the previous version does not have', async () => {
    const { status, output } = await check(repository('contract-missing-file'));
    expect(output).toContain(
      'contract annotation names 20250101000000_gone.sql, not in the previous version',
    );
    expect(problems(output)).toContain('dropped or renamed column app.item.note');
    expect(status).toBe(1);
  });

  it('accepts only what the annotated file itself does', async () => {
    const { status, output } = await check(repository('contract-one-of-two'));
    expect(problems(output), output).toEqual(['dropped or renamed table app.category']);
    expect(output).toContain('accepted: dropped or renamed column app.item.note');
    expect(status).toBe(1);
  });

  it('reads the annotation from the first line only', async () => {
    const { status, output } = await check(repository('contract-not-first-line'));
    expect(problems(output)).toEqual(['dropped or renamed column app.item.note']);
    expect(status).toBe(1);
  });
});

describe('db:check static part', () => {
  it('is red when a file of the previous version was edited, even by a comment', async () => {
    const directory = repository();
    writeFileSync(join(directory, BASE), '-- edited\n', { flag: 'a' });
    const { status, output } = await check(directory);
    expect(problems(output)).toContain(`migration of the previous version was edited: ${BASE}`);
    expect(status).toBe(1);
  });

  it('is red when a file of the previous version was removed', async () => {
    const directory = repository('additive');
    rmSync(join(directory, BASE));
    const { status, output } = await check(directory);
    expect(problems(output)).toContain(`migration of the previous version was removed: ${BASE}`);
    expect(status).toBe(1);
  });

  it('is red when a new file is not later than every file of the previous version', async () => {
    const directory = repository();
    const early = `${MIGRATIONS}/20250601000000_early.sql`;
    write(directory, early, 'CREATE TABLE app.early (id int);\n');
    const { status, output } = await check(directory);
    expect(problems(output)).toContain(
      `new migration ${early} must have a timestamp later than 20260101000000`,
    );
    expect(status).toBe(1);
  });

  it('compares with the merge base, but orders after the target branch as it is now', async () => {
    const directory = repository('additive');
    git(directory, 'switch', '--quiet', 'target');
    const theirs = `${MIGRATIONS}/20260301000000_theirs.sql`;
    write(directory, theirs, 'CREATE TABLE app.theirs (id int);\n');
    commit(directory);
    git(directory, 'switch', '--quiet', 'change');
    const { status, output } = await check(directory);
    expect(problems(output)).toEqual([
      `new migration ${NEW} must have a timestamp later than 20260301000000`,
    ]);
    expect(status).toBe(1);
  });

  it('is red on a badly named file', async () => {
    const directory = repository();
    write(directory, `${MIGRATIONS}/later.sql`, 'SELECT 1;\n');
    const { status, output } = await check(directory);
    expect(output).toContain('Not a migration file');
    expect(status).not.toBe(0);
  });
});

describe('db:check refuses to guess', () => {
  it('exits with an error on an unknown base ref', async () => {
    const { status, output } = await check(repository('additive'), '--base', 'no-such-branch');
    expect(output).toContain('db:check: could not check: git rev-parse');
    expect(output).not.toContain('passed');
    expect(status).toBe(2);
  });

  it('exits with an error without a base ref', async () => {
    const { status, output } = await check(repository(), '--base', '');
    expect(output).toContain('usage: pnpm db:check --base <ref>');
    expect(status).toBe(2);
  });

  it('exits with an error on a shallow repository', async () => {
    const source = repository('additive');
    const shallow = join(temporary, String(count++));
    execFileSync('git', ['clone', '--quiet', '--depth', '1', `file://${source}`, shallow]);
    const { status, output } = await check(shallow, '--base', 'HEAD');
    expect(output).toContain('The repository is shallow');
    expect(status).toBe(2);
  });
});
