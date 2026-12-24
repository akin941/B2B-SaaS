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

describe.concurrent('db:check finds what would break the previous version', () => {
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

describe.concurrent('db:check contract phase', () => {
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

describe.concurrent('db:check static part', () => {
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

describe.concurrent('db:check refuses to guess', () => {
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

describe.concurrent('db:check repair of an out-of-order migration', () => {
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

describe.concurrent('db:check base', () => {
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

describe.concurrent('db:check symbolic links', () => {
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

describe.concurrent('db:check isolation changes', () => {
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

describe.concurrent('db:check push of a branch without commits of its own', () => {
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

describe.concurrent('db:check repair that also removes something', () => {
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
