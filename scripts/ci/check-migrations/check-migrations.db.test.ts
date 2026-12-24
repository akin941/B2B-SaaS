/**
 * `pnpm db:check` itself, against a throwaway git repository built from the fixtures: every kind
 * of incompatible change is red and names the object, the additive one is green.
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  discoverMigrations,
  findMigrationRoots,
  migrateToLatest,
} from '../../../packages/db/src/migrate/index.ts';
import {
  createScratchDatabase,
  localConnection,
} from '../../../packages/db/src/test-support/index.ts';
import { unplanned } from './bodies.ts';
import { withUnseenRows } from './unseen-rows.ts';

const script = resolve(import.meta.dirname, 'main.ts');
const fixtures = resolve(import.meta.dirname, '../../../packages/db/test/fixtures/check');
const VIEWS = 'scripts/ci/check-migrations/allowed-views.txt';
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
  write(directory, VIEWS, 'report.item_label\n');
  commit(directory);
  git(directory, 'switch', '--quiet', '--create', 'change');
  if (change !== undefined) {
    cpSync(join(fixtures, change), join(directory, MIGRATIONS), { recursive: true });
  }
  // A commit of its own even without a change: the base must not be the commit under check.
  commit(directory);
  return directory;
}

function check(
  directory: string,
  args: string[] = [],
  env: Record<string, string> = {},
): Promise<{ status: number; output: string }> {
  const base = args.length > 0 ? args : ['--base', 'target'];
  return new Promise((done) => {
    execFile(
      process.execPath,
      [script, '--repo', directory, ...base],
      // Not the summary of the CI job that runs this suite.
      {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_EVENT_NAME: '', ...env },
      },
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
    ['redefine-unique-index', ['changed unique index item_code_once on app.item']],
    ['redefine-unique-constraint', ['changed UNIQUE constraint slot_code_key on app.slot']],
    ['function-result', ['changed result type of function app.item_code(integer)']],
    ['drop-type', ['dropped or renamed type app.unused_kind']],
    ['rename-type', ['dropped or renamed type app.unused_kind']],
    ['force-rls', ['row-level security forced on app.slot']],
    ['restrictive-policy', ['new restrictive policy item_narrow on app.item']],
    ['kind-change', ['report.item_label changed from a view to a materialized view']],
    ['drop-primary-key', ['dropped primary key slot_pkey on app.slot']],
    ['drop-exclusion', ['dropped exclusion constraint slot_span_excl on app.slot']],
    ['disable-rls', ['row-level security switched off for app.item']],
    ['no-force-rls', ['row-level security no longer forced on app.item']],
    ['permissive-policy', ['new permissive policy item_open on app.item']],
    [
      'contract-on-isolation',
      [
        'row-level security switched off for app.item',
        'new permissive policy item_open on app.item',
      ],
    ],
    [
      'rename-and-open',
      [
        'row-level security switched off for app.item',
        'new permissive policy item_open on app.item',
      ],
    ],
    ['rename-and-unforce', ['row-level security no longer forced on app.item']],
    ['contract-on-policy', ['changed policy item_all on app.item']],
    ['contract-on-function', ['changed function app.current_tenant(), which a policy uses']],
    ['isolation-on-column', ['dropped or renamed column app.item.note']],
    ['isolation-on-rls-off', ['row-level security switched off for app.item']],
    ['new-rule', ['new rule item_no_delete on app.item']],
    ['drop-rule', ['dropped rule item_keep on app.item']],
    ['new-trigger', ['new trigger item_refuse on app.item']],
    ['disable-trigger', ['changed trigger item_touch on app.item']],
    ['drop-trigger', ['dropped trigger item_touch on app.item']],
    ['drop-nullable-default', ['column app.slot.flag lost its default']],
    ['function-arguments', ['changed arguments of function app.greet(integer)']],
    ['policy-function', ['changed function app.current_tenant(), which a policy uses']],
    [
      'default-function',
      ['changed function app.default_flag(), which a policy, CHECK or default uses'],
    ],
    [
      'check-function',
      ['changed function app.flag_ok(text), which a policy, CHECK or default uses'],
    ],
    [
      'view-elsewhere',
      [
        'view report.item_note is not allowed: it needs security_invoker = true and an entry in allowed-views.txt',
      ],
    ],
    ['set-not-null-not-valid', ['column app.item.note became NOT NULL']],
    ['required-generated-column', ['new NOT NULL column without a default: app.item.extra']],
    ['unique-generated-column', ['new UNIQUE constraint item_extra_key on app.item']],
    ['required-column', ['new NOT NULL column without a default: app.item.extra']],
    ['required-column-null-default', ['new NOT NULL column without a default: app.item.extra']],
    ['drop-default', ['column app.item.code lost its default']],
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
    ['change-policy', ['changed policy item_all on app.item']],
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
    ['materialized-view', ['materialized view app.item_total is not allowed']],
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
    write(directory, VIEWS, 'report.item_label\napp.item_view\n');
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('refuses a listed view that does not run as its caller', async () => {
    const directory = repository('view');
    write(directory, VIEWS, 'report.item_label\napp.item_view\n');
    expect((await check(directory)).status).toBe(1);
  });

  it('is red when from zero and from the previous version build different schemas', async () => {
    const { status, output } = await check(repository('paths-differ'));
    expect(problems(output), output).toContain(
      'from zero and from the previous version differ: relation app.only_from_zero',
    );
    expect(status).toBe(1);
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
        '20260101000000_base.sql covers column app.item.note -- no release reads the note any more)',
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

  it('accepts a renamed table that leaves a security_invoker view under the old name', async () => {
    const directory = repository('rename-keeping-view');
    write(directory, VIEWS, 'report.item_label\napp.item\n');
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('does not take a name of one kind for another of the same name', async () => {
    const { status, output } = await check(repository('covers-other-kind'));
    expect(problems(output), output).toEqual(['new trigger note on app.item']);
    expect(output).toContain('accepted: dropped or renamed column app.item.note');
    expect(status).toBe(1);
  });

  it('is red on an entry that matches nothing its file does', async () => {
    const { status, output } = await check(repository('covers-unused'));
    expect(problems(output), output).toEqual(
      ['table app.item', 'column app.nope.x', 'schema app'].map(
        (entry) => `${NEW}: covers "${entry}", which matches nothing this file does`,
      ),
    );
    expect(status).toBe(1);
  });

  it('covers only the objects it names', async () => {
    const { status, output } = await check(repository('contract-covers-only-named'));
    expect(problems(output), output).toEqual([
      'dropped or renamed column app.item.title',
      'dropped or renamed table app.category',
      'privilege revoked: app_runtime DELETE app.item',
    ]);
    expect(output).toContain('accepted: dropped or renamed column app.item.note');
    expect(status).toBe(1);
  });

  it('does not let a later file repeat a finding on the strength of an earlier one', async () => {
    const { status, output } = await check(repository('contract-repeat'));
    expect(problems(output), output).toEqual(['changed policy item_all on app.item']);
    expect(status).toBe(1);
  });

  it('accepts a contract on a migration that is earlier in the same change', async () => {
    const { status, output } = await check(repository('expand-then-contract'));
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('refuses an annotation that names no object', async () => {
    const { status, output } = await check(repository('contract-without-objects'));
    expect(output).toContain('malformed annotation');
    expect(problems(output)).toContain('dropped or renamed column app.item.note');
    expect(status).toBe(1);
  });

  it('writes accepted findings to the step summary of the CI job', async () => {
    const summary = join(temporary, `summary-${String(count++)}`);
    const { status } = await check(repository('contract'), [], { GITHUB_STEP_SUMMARY: summary });
    expect(status).toBe(0);
    expect(readFileSync(summary, 'utf8')).toContain('dropped or renamed column app.item.note');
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
    const { status, output } = await check(repository('additive'), ['--base', 'no-such-branch']);
    expect(output).toContain('db:check: could not check: git rev-parse');
    expect(output).not.toContain('passed');
    expect(status).toBe(2);
  });

  it('exits with an error without a base ref', async () => {
    const { status, output } = await check(repository(), ['--base', '']);
    expect(output).toContain('usage: pnpm db:check --base <ref>');
    expect(status).toBe(2);
  });

  it('exits with an error on a shallow repository', async () => {
    const source = repository('additive');
    const shallow = join(temporary, String(count++));
    execFileSync('git', ['clone', '--quiet', '--depth', '1', `file://${source}`, shallow]);
    const { status, output } = await check(shallow, ['--base', 'HEAD']);
    expect(output).toContain('The repository is shallow');
    expect(status).toBe(2);
  });
});

/** Two files that reached the target in the wrong order, and the file that repairs it. */
const LATE = `${MIGRATIONS}/20260115000000_late.sql`;
const EARLY_MERGE = `${MIGRATIONS}/20260120000000_first_merged.sql`;
const REPAIR = `${MIGRATIONS}/20260201000000_repair.sql`;
const MARKER = '-- supersedes: 20260115000000_late.sql -- merged after a later file\n';
const LATE_SQL = 'ALTER TABLE app.category ADD COLUMN late int;\n';
const REPAIR_SQL = 'ALTER TABLE app.category ADD COLUMN IF NOT EXISTS late int;\n';
const FIRST_SQL = 'ALTER TABLE app.category ADD COLUMN first int;\n';

function outOfOrder(): string {
  const directory = repository();
  git(directory, 'switch', '--quiet', 'target');
  write(directory, EARLY_MERGE, FIRST_SQL);
  write(directory, LATE, LATE_SQL);
  commit(directory);
  git(directory, 'switch', '--quiet', '--create', 'repair');
  commit(directory);
  return directory;
}

describe('db:check repair of an out-of-order migration', () => {
  it('accepts a later file that supersedes it and builds the same schema', async () => {
    const directory = outOfOrder();
    write(directory, REPAIR, MARKER + REPAIR_SQL);
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('is red when the repair does not carry what the superseded file did', async () => {
    const directory = outOfOrder();
    write(directory, REPAIR, `${MARKER}SELECT 1;\n`);
    const { status, output } = await check(directory);
    expect(problems(output).join('\n')).toContain(
      'a database that never ran 20260115000000_late.sql differs: column app.category.late',
    );
    expect(status).toBe(1);
  });

  it('does not let the marker hide a removed file', async () => {
    const directory = outOfOrder();
    write(directory, REPAIR, MARKER + REPAIR_SQL);
    rmSync(join(directory, LATE));
    const { status, output } = await check(directory);
    // Refused before anything is compared: the marker names a file that is not there.
    expect(problems(output).join('\n')).toContain(
      'supersedes 20260115000000_late.sql, which is not an earlier migration here',
    );
    expect(status).toBe(1);
  });

  it('promotes the three files to a branch that has only the one merged first', async () => {
    const directory = repository();
    git(directory, 'switch', '--quiet', 'target');
    write(directory, EARLY_MERGE, FIRST_SQL);
    commit(directory);
    git(directory, 'switch', '--quiet', '--create', 'promotion');
    write(directory, LATE, LATE_SQL);
    write(directory, REPAIR, MARKER + REPAIR_SQL);
    commit(directory);
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('is red without the marker', async () => {
    const directory = repository();
    git(directory, 'switch', '--quiet', 'target');
    write(directory, EARLY_MERGE, FIRST_SQL);
    commit(directory);
    git(directory, 'switch', '--quiet', '--create', 'late');
    write(directory, LATE, LATE_SQL);
    commit(directory);
    const { status, output } = await check(directory);
    expect(problems(output).join('\n')).toContain('must have a timestamp later than');
    expect(status).toBe(1);
  });
});

describe('db:check base', () => {
  it('refuses a base that is the commit under check', async () => {
    const directory = repository('drop-table');
    const { status, output } = await check(directory, ['--base', 'HEAD']);
    expect(output).toContain('nothing would be compared');
    expect(output).not.toContain('passed');
    expect(status).toBe(2);
  });

  it('compares uncommitted migrations with HEAD', async () => {
    const directory = repository();
    write(directory, NEW, 'DROP TABLE app.category;\n');
    const { status, output } = await check(directory, ['--base', 'HEAD']);
    expect(problems(output)).toContain('dropped or renamed table app.category');
    expect(status).toBe(1);
  });

  it('allows the first run, when the base has no migration to protect', async () => {
    const directory = join(temporary, String(count++));
    mkdirSync(directory);
    execFileSync('git', ['init', '--quiet', '--initial-branch=target', directory]);
    commit(directory);
    const { status, output } = await check(directory, ['--base', 'HEAD']);
    expect(status, output).toBe(0);
  });

  it('exits 2, not 1, when the database cannot be reached', async () => {
    const { status, output } = await check(repository('additive'), [], { AIBOS_DB_PORT: '1' });
    expect(output).toContain('db:check: could not check');
    expect(status).toBe(2);
  });
});

describe('db:check symbolic links', () => {
  const linked = (directory: string) => {
    renameSync(join(directory, MIGRATIONS), join(directory, 'elsewhere'));
    symlinkSync('../../elsewhere', join(directory, MIGRATIONS));
  };

  it('is red on a symlinked migrations directory', async () => {
    const directory = repository();
    linked(directory);
    const { status, output } = await check(directory);
    expect(output).toContain('Migration root is not a directory');
    expect(status).not.toBe(0);
  });

  it('is red on a symlinked migrations directory in the previous version', async () => {
    const directory = repository();
    git(directory, 'switch', '--quiet', 'target');
    linked(directory);
    commit(directory);
    git(directory, 'switch', '--quiet', '--create', 'on-top');
    commit(directory);
    writeFileSync(join(directory, BASE), '-- edited behind the link\n', { flag: 'a' });
    const { status, output } = await check(directory);
    expect(output).toContain('Not a directory at');
    expect(status).not.toBe(0);
  });
});

describe('db:check isolation changes', () => {
  it.each<[string, string[]]>([
    ['isolation-alter-policy', ['changed policy item_all on app.item']],
    [
      'isolation-rename-policy',
      ['dropped policy item_all on app.item', 'new permissive policy item_every on app.item'],
    ],
    ['isolation-add-policy', ['new permissive policy item_auth on app.item']],
    ['isolation-drop-policy', ['dropped policy item_all on app.item']],
    ['isolation-function', ['changed function app.current_tenant(), which a policy uses']],
  ])('%s is green and listed apart from contract findings', async (name, expected) => {
    const summary = join(temporary, `summary-${String(count++)}`);
    const { status, output } = await check(repository(name), [], { GITHUB_STEP_SUMMARY: summary });
    expect(problems(output), output).toEqual([]);
    const written = readFileSync(summary, 'utf8');
    expect(written).toContain('### db:check: accepted isolation changes');
    expect(written).not.toContain('accepted contract findings');
    for (const finding of expected) {
      expect(output).toContain(`db:check: accepted isolation change: ${finding}`);
      expect(written).toContain(`- ${finding}`);
    }
    expect(status).toBe(0);
  });

  it('refuses a contract and an isolation line in one file', async () => {
    const { status, output } = await check(repository('isolation-and-contract'));
    expect(problems(output).join('\n')).toContain('split it into two files');
    expect(status).toBe(1);
  });

  it('needs no annotation for a first tenant table with its policy', async () => {
    const { status, output } = await check(repository('tenant-table'));
    expect(problems(output), output).toEqual([]);
    expect(output).not.toContain('accepted');
    expect(status).toBe(0);
  });
});

describe('db:check push of a branch without commits of its own', () => {
  const pushed = (branch: string, event = 'push') =>
    check(repository(), ['--base', 'HEAD'], {
      GITHUB_EVENT_NAME: event,
      GITHUB_REF_NAME: branch,
    });

  it('has nothing to check on another branch, and says so', async () => {
    const { status, output } = await pushed('task/something');
    expect(output).toContain('db:check: nothing to check');
    expect(status).toBe(0);
  });

  it.each([
    ['next', 'push'],
    ['main', 'push'],
    ['task/something', 'pull_request'],
  ])('still refuses on %s (%s)', async (branch, event) => {
    const { status, output } = await pushed(branch, event);
    expect(output).toContain('nothing would be compared');
    expect(status).toBe(2);
  });
});

describe('db:check repair that also removes something', () => {
  const contract =
    '-- contract: 20260101000000_base.sql covers column app.item.note -- not read any more\n';

  it('takes a supersedes line and a contract line together', async () => {
    const directory = repository();
    git(directory, 'switch', '--quiet', 'target');
    write(directory, EARLY_MERGE, FIRST_SQL);
    commit(directory);
    git(directory, 'switch', '--quiet', '--create', 'promotion');
    write(directory, LATE, `${contract}ALTER TABLE app.item DROP COLUMN note;\n`);
    write(
      directory,
      REPAIR,
      `${MARKER}${contract}ALTER TABLE app.item DROP COLUMN IF EXISTS note;\n`,
    );
    commit(directory);
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(output).toContain('accepted: dropped or renamed column app.item.note');
    expect(status).toBe(0);
  });
});

describe('db:check rows that a migration cannot see', () => {
  const TREE = `${MIGRATIONS}/20260115000000_forced.sql`;
  /** Two tables forced on their owner, and one with a policy that shows the owner every row. */
  const forced = ['node', 'child', 'open']
    .map(
      (name) => `CREATE TABLE app.${name} (id int PRIMARY KEY, node_id int);
ALTER TABLE app.${name} ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.${name} FORCE ROW LEVEL SECURITY;`,
    )
    .concat(
      'CREATE POLICY everything ON app.open USING (true) WITH CHECK (true);',
      'CREATE TABLE app.pair (node_id int, link int, UNIQUE (node_id, link));',
      'ALTER TABLE app.pair ENABLE ROW LEVEL SECURITY;',
      'ALTER TABLE app.pair FORCE ROW LEVEL SECURITY;',
      'CREATE TABLE app.narrow (id int);',
      'ALTER TABLE app.narrow ENABLE ROW LEVEL SECURITY;',
      'ALTER TABLE app.narrow FORCE ROW LEVEL SECURITY;',
      'CREATE POLICY everything ON app.narrow USING (true) WITH CHECK (true);',
      'CREATE POLICY part ON app.narrow AS RESTRICTIVE USING (id > 0);',
      'CREATE FUNCTION app.reset() RETURNS void LANGUAGE sql',
      '  AS $f$ UPDATE app.child SET node_id = 0 $f$;',
    )
    .join('\n');

  function change(sql: string): string {
    const directory = repository();
    git(directory, 'switch', '--quiet', 'target');
    write(directory, TREE, forced);
    commit(directory);
    git(directory, 'switch', '--quiet', '--create', 'rows');
    write(directory, NEW, sql);
    commit(directory);
    return directory;
  }

  const lifted = (tables: string[], statement: string) =>
    [
      ...tables.map((table) => `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`),
      statement,
      ...tables.map((table) => `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`),
    ].join('\n');

  const key = (table: string, target: string) =>
    `ALTER TABLE ${table} ADD CONSTRAINT link_fkey FOREIGN KEY (node_id) REFERENCES ${target};`;

  it.each<[string, string, string]>([
    ['a foreign key on a forced table', key('app.child', 'app.category'), 'app.child'],
    ['a foreign key to a forced table only', key('app.open', 'app.node'), 'app.node'],
    [
      'a key with only one side lifted',
      lifted(['app.child'], key('app.child', 'app.node')),
      'app.node',
    ],
    ['an UPDATE', 'UPDATE app.node SET node_id = 1;', 'app.node'],
    ['a DELETE', 'DELETE FROM app.node;', 'app.node'],
    [
      'an INSERT … SELECT that reads one',
      'INSERT INTO app.open SELECT * FROM app.node;',
      'app.node',
    ],
    [
      'an INSERT … SELECT that fills one',
      'INSERT INTO app.node SELECT * FROM app.open;',
      'app.node',
    ],
    [
      'a fill inside a DO block',
      "DO $$ BEGIN EXECUTE 'UPDATE app.node SET id = id'; END $$;",
      'app.node',
    ],
    [
      'a fill before the lift',
      `UPDATE app.node SET id = id;\n${lifted(['app.node'], '')}`,
      'app.node',
    ],
  ])('%s is red', async (_name, sql, table) => {
    const { status, output } = await check(change(sql));
    expect(output).toContain(`reads or writes ${table} as its owner`);
    expect(status).toBe(1);
  });

  /** A loop over a table that has no row here: its body is never planned. */
  const loop = (body: string) =>
    `DO $$ DECLARE r record; BEGIN FOR r IN SELECT id FROM app.node LOOP ${body} END LOOP; END $$;`;
  const fill = 'UPDATE app.child SET node_id = r.id;';
  const named = 'app.child: a DO block or function of the file writes rows and names it';
  const each = `CREATE FUNCTION app.fill(n int) RETURNS void LANGUAGE sql
  AS $f$ UPDATE app.child SET node_id = n $f$;`;

  it.each<[string, string]>([
    ['a loop', lifted(['app.node'], loop(fill))],
    [
      'a guard',
      lifted(
        ['app.node'],
        `DO $$ BEGIN IF EXISTS (SELECT FROM app.node) THEN ${fill.replace('r.id', '1')} END IF; END $$;`,
      ),
    ],
    [
      'a function called for each row',
      `${each}\n${lifted(['app.node'], loop('PERFORM app.fill(r.id);'))}`,
    ],
    [
      'a source read in a loop',
      lifted(['app.node'], loop('INSERT INTO app.open SELECT * FROM app.child;')),
    ],
    [
      'a lift that is only a comment',
      `-- ALTER TABLE app.child NO FORCE ROW LEVEL SECURITY;\n${lifted(['app.node'], loop(fill))}\n` +
        '-- ALTER TABLE app.child FORCE ROW LEVEL SECURITY;',
    ],
    [
      'a lift put back before the block',
      `${lifted(['app.child'], '')}\n${lifted(['app.node'], loop(fill))}`,
    ],
    ['a $$ in a comment before the block', `-- costs $$\n${lifted(['app.node'], loop(fill))}`],
  ])('a fill in %s is red without the lift', async (_name, sql) => {
    const { status, output } = await check(change(sql));
    expect(output).toContain(named);
    expect(status).toBe(1);
  });

  it.each<[string, string]>([
    ['a loop', lifted(['app.node', 'app.child'], loop(fill))],
    [
      'a function called for each row',
      lifted(['app.node', 'app.child'], `${each}\n${loop('PERFORM app.fill(r.id);')}`),
    ],
  ])('a fill in %s is green with both tables lifted', async (_name, sql) => {
    const { status, output } = await check(change(sql));
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  // `app.reset` is of the previous version and writes a forced table.
  it.each([
    'REVOKE ALL ON FUNCTION app.reset() FROM PUBLIC;',
    'GRANT EXECUTE ON FUNCTION app.reset() TO app_runtime;',
    'DROP FUNCTION IF EXISTS app.reset();',
    'REVOKE ALL ON FUNCTION app.other(int, text), app.reset() FROM PUBLIC;',
  ])('does not take %s for a call', (sql) => {
    const routines = [{ name: 'reset', body: 'UPDATE app.child SET node_id = 0' }];
    const hidden = [{ schema: 'app', name: 'child' }];
    expect(unplanned(sql, hidden, routines)).toEqual([]);
    expect(unplanned(`${sql}\nSELECT app.reset();`, hidden, routines)).toHaveLength(1);
    const trigger = 'CREATE TRIGGER t AFTER INSERT ON app.open EXECUTE FUNCTION app.reset();';
    expect(unplanned(`${sql}\n${trigger}`, hidden, routines)).toHaveLength(1);
  });

  it('is red on a real call of such a function, and green with its table lifted', async () => {
    expect((await check(change('SELECT app.reset();'))).status).toBe(1);
    const { status, output } = await check(change(lifted(['app.child'], 'SELECT app.reset();')));
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  const hides = (table: string) =>
    `${table}: the file writes to it or adds a key with it, and ends with FORCE`;
  const restrict = 'CREATE POLICY part ON app.open AS RESTRICTIVE USING (id > 0);';

  it.each<[string, string, string]>([
    [
      'the policy that showed every row is dropped, then a write',
      'DROP POLICY everything ON app.open;\nUPDATE app.open SET id = 1;',
      hides('app.open'),
    ],
    [
      'a restrictive policy is made, then a write',
      `${restrict}\nUPDATE app.open SET id = 1;`,
      hides('app.open'),
    ],
    [
      'a restrictive policy is made, then a key',
      `${restrict}\n${key('app.open', 'app.category')}`,
      hides('app.open'),
    ],
    [
      'FORCE is switched on, then a write',
      'ALTER TABLE app.category ENABLE ROW LEVEL SECURITY;\n' +
        'ALTER TABLE app.category FORCE ROW LEVEL SECURITY;\nUPDATE app.category SET id = 1;',
      hides('app.category'),
    ],
    [
      'a restrictive policy was there before',
      'UPDATE app.narrow SET id = 1;',
      'reads or writes app.narrow as its owner',
    ],
    [
      'row-level security is switched off and left off',
      'ALTER TABLE app.node DISABLE ROW LEVEL SECURITY;',
      'app.node is left without FORCE row-level security',
    ],
  ])('is red when %s', async (_name, sql, expected) => {
    const { status, output } = await check(change(sql));
    expect(output).toContain(expected);
    if (expected.startsWith('app.open:')) {
      expect(output).toContain('put the write in one file and the FORCE or policy change in the');
    }
    expect(status).toBe(1);
  });

  it('is red when FORCE is not put back, on a table of the same change too', async () => {
    const directory = change('ALTER TABLE app.later NO FORCE ROW LEVEL SECURITY;');
    write(
      directory,
      `${MIGRATIONS}/20260120000000_later.sql`,
      'CREATE TABLE app.later (id int);\n' +
        'ALTER TABLE app.later ENABLE ROW LEVEL SECURITY;\n' +
        'ALTER TABLE app.later FORCE ROW LEVEL SECURITY;',
    );
    commit(directory);
    const { status, output } = await check(directory);
    expect(problems(output), output).toContain(
      `${NEW}: app.later is left without FORCE row-level security`,
    );
    expect(status).toBe(1);
  });

  it.each<[string, string]>([
    [
      'data filled with FORCE lifted and put back',
      lifted(
        ['app.node', 'app.child'],
        'UPDATE app.node SET id = id; INSERT INTO app.child SELECT * FROM app.node;\n' +
          'DELETE FROM app.child;',
      ),
    ],
    [
      'data filled in a table whose policy shows the owner every row',
      'UPDATE app.open SET id = 1;',
    ],
    [
      'a table of the same file, filled, with a key in its definition',
      'CREATE TABLE app.fresh (id int PRIMARY KEY, node_id int REFERENCES app.node);\n' +
        'INSERT INTO app.fresh SELECT g, NULL FROM generate_series(1, 2) AS g;\n' +
        'UPDATE app.fresh SET id = id + 10;',
    ],
  ])('%s is green', async (_name, sql) => {
    const { status, output } = await check(change(sql));
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  it('a foreign key added with both sides lifted is green', async () => {
    const header =
      '-- contract: 20260115000000_forced.sql covers constraint app.child.link_fkey -- test\n';
    const directory = change(
      header + lifted(['app.child', 'app.node'], key('app.child', 'app.node')),
    );
    const { status, output } = await check(directory);
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  /** A new column and a key on it: `app.child` and `app.node` are forced, nothing is lifted. */
  const column = (definition = 'int') => `ALTER TABLE app.child ADD COLUMN link ${definition};`;
  const link = (match = '', columns = 'link', target = 'app.node') =>
    `ALTER TABLE app.child ADD CONSTRAINT link_fkey FOREIGN KEY (${columns}) ` +
    `REFERENCES ${target} ${match};`;
  const filled = 'UPDATE app.child SET link = id;';
  const also = (extra: string) => [column(), link(), extra].join('\n');
  const before = (extra: string) => [column(), extra, link()].join('\n');
  const refused = 'reads or writes app.child as its owner';

  it.each<[string, string, string]>([
    ['a column added and filled before the key', before(filled), refused],
    [
      'a column filled with FORCE lifted and put back, the key outside',
      before(lifted(['app.child'], filled)),
      'writes to it',
    ],
    ['the same without a write, only the lift', before(lifted(['app.child'], '')), 'lifts FORCE'],
    [
      'a write after the key, with FORCE lifted',
      also(lifted(['app.child'], filled)),
      'writes to it',
    ],
    [
      'an INSERT inside a DO block, lifted',
      before(lifted(['app.child'], 'DO $$ BEGIN INSERT INTO app.child VALUES (1); END $$;')),
      'writes to it',
    ],
    [
      'a DELETE by a function that is called, lifted',
      before(
        'CREATE FUNCTION app.clear() RETURNS void LANGUAGE sql AS $$ DELETE FROM app.child $$;\n' +
          lifted(['app.child'], 'SELECT app.clear();'),
      ),
      'writes to it',
    ],
    [
      'a MERGE, lifted',
      before(
        lifted(
          ['app.child'],
          'MERGE INTO app.child USING (SELECT 1) AS one ON true WHEN MATCHED THEN UPDATE SET link = 1;',
        ),
      ),
      'writes to it',
    ],
    [
      'a column filled by a rewrite',
      before('ALTER TABLE app.child ALTER COLUMN link TYPE bigint USING id;'),
      'rewrites it',
    ],
    ['a generated column', `${column('int GENERATED ALWAYS AS (id) STORED')}\n${link()}`, refused],
    ['a column with a default', `${column('int DEFAULT 1')}\n${link()}`, refused],
    [
      'a column whose default is dropped again',
      `${column('int DEFAULT 1')}\nALTER TABLE app.child ALTER COLUMN link DROP DEFAULT;\n${link()}`,
      refused,
    ],
    ['a column that was there before', link('', 'node_id'), refused],
    [
      'MATCH FULL',
      `${column()}\n${link('MATCH FULL', 'node_id, link', 'app.pair (node_id, link)')}`,
      refused,
    ],
  ])('a key on %s is red', async (_name, sql, expected) => {
    const directory = change(sql);
    const { status, output } = await check(directory);
    expect(output).toContain(expected);
    expect(status).toBe(1);
  });

  it.each<[string, string]>([
    ['a new, empty column', also('')],
    [
      'a new column beside one that was there',
      // Such a key binds a column that was there, so it is a contract change of its own.
      '-- contract: 20260115000000_forced.sql covers constraint app.child.link_fkey -- test\n' +
        `${column()}\n${link('', 'node_id, link', 'app.pair (node_id, link)')}`,
    ],
  ])('a key on %s is green without a lift', async (_name, sql) => {
    const { status, output } = await check(change(sql));
    expect(problems(output), output).toEqual([]);
    expect(status).toBe(0);
  });

  /** The repository's migrations applied one at a time, each watched; `extra` comes last. */
  async function watched(extra?: string): Promise<string[]> {
    const root = resolve(import.meta.dirname, '../../..');
    const files = await discoverMigrations(await findMigrationRoots(root));
    const database = await createScratchDatabase();
    const directory = join(temporary, String(count++));
    mkdirSync(directory);
    const connection = localConnection({ role: 'app_owner', database: database.name });
    const run = async (name: string, sql: string) => {
      writeFileSync(join(directory, name), sql);
      await migrateToLatest({
        connection,
        roots: [directory],
        log: () => undefined,
        verbose: true,
      });
    };
    try {
      const found: string[] = [];
      for (const { name, sql } of files) {
        const problems = await withUnseenRows(database, () => run(name, sql), sql);
        found.push(...problems.map((problem) => `${name}: ${problem}`));
      }
      if (extra === undefined) return found;
      return await withUnseenRows(database, () => run('20990101000000_extra.sql', extra), extra);
    } finally {
      await database.drop();
    }
  }

  // The promotion to `main` judges every file that is there as a new one.
  it('passes every migration of this repository', async () => {
    expect(await watched()).toEqual([]);
  });

  const perTenant = `DO $$ DECLARE t record; BEGIN
    FOR t IN SELECT id FROM app.tenant LOOP
      UPDATE app.org_node SET name = name || '!' WHERE tenant_id = t.id;
    END LOOP; END $$;`;

  it('refuses a fill per tenant of a real table that stays forced, and passes it lifted', async () => {
    expect(await watched(lifted(['app.tenant'], perTenant))).toEqual([
      expect.stringContaining('app.org_node: a DO block or function of the file writes rows'),
    ]);
    expect(await watched(lifted(['app.tenant', 'app.org_node'], perTenant))).toEqual([]);
  });
});
