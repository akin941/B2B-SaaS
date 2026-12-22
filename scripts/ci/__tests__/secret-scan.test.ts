/**
 * Runs the real secret-scan.ts with the real pinned gitleaks on throwaway repositories. Every
 * secret-shaped input is assembled at run time: none is written in this file.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NEUTRAL, repository } from './fixture.ts';
import { ci, root, run } from './helpers.ts';

const SLOW = { timeout: 60_000 };

beforeAll(() => {
  // Downloads only when the archive is not there yet; verifies it either way.
  const result = run('node', [join(ci, 'gitleaks.ts'), 'install']);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
}, 180_000);

const repositories: (() => void)[] = [];
afterEach(() => {
  for (const remove of repositories.splice(0)) remove();
});

function repo() {
  const made = repository();
  repositories.push(made.remove);
  return made;
}

/**
 * The entries of this repository's allowlist name its own files: in a throwaway repository each of
 * them would be stale. Only the scan of this repository reads that list.
 */
const NO_ENTRIES = join(mkdtempSync(join(tmpdir(), 'allowlist-')), 'none.txt');
writeFileSync(NO_ENTRIES, '');
afterAll(() => {
  rmSync(dirname(NO_ENTRIES), { recursive: true, force: true });
});

function scan(cwd: string, args: string[] = [], env: Record<string, string> = {}) {
  const list = cwd === root || args.includes('--allowlist') ? [] : ['--allowlist', NO_ENTRIES];
  const result = run('node', [join(ci, 'secret-scan.ts'), ...args, ...list], {
    cwd,
    env: { ...NEUTRAL, ...env },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/**
 * The inputs are generated from a counter, not at random: a run of this suite reads the same values
 * every time, so a value that a rule happens to let pass cannot make the gate fail now and then.
 */
let generated = 0;
const chars = (length: number, alphabet = ALPHABET): string => {
  generated += 1;
  const bytes: number[] = [];
  for (let block = 0; bytes.length < length; block += 1) {
    const seed = `${String(generated)}.${String(block)}`;
    bytes.push(...createHash('sha256').update(seed).digest());
  }
  return bytes
    .slice(0, length)
    .map((byte) => alphabet[byte % alphabet.length])
    .join('');
};
/** High entropy, with a digit, never a word. */
const random = (length: number): string => `Q7${chars(length - 2)}`;
const upper = (length: number): string => chars(length, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
const join_ = (...parts: string[]): string => parts.join('');

const key = {
  github: () => join_('gh', 'p_', random(36)),
  password: () => random(24),
};

/** One case per rule of secret-rules.toml: [rule, value that must be reported, file content]. */
const RULES: [string, () => [value: string, content: string]][] = [
  [
    'aibos-private-key',
    () => {
      const header = join_('-----BEGIN ', 'RSA PRIVATE', ' KEY-----');
      return [header, `${header}\n`];
    },
  ],
  ['aibos-anthropic-key', () => same(join_('sk-', 'ant-', 'api03-', random(40)))],
  ['aibos-openai-key', () => same(join_('sk-', 'proj-', random(40)))],
  ['aibos-openai-key', () => same(join_('sk', '-', random(48)))],
  ['aibos-openrouter-key', () => same(join_('sk-', 'or-v1-', chars(64, '0123456789abcdef')))],
  ['aibos-github-token', () => same(key.github())],
  ['aibos-github-token', () => same(join_('github', '_pat_', random(60)))],
  ['aibos-aws-access-key', () => same(join_('AK', 'IA', upper(16)))],
  ['aibos-google-key', () => same(join_('AI', 'za', random(35)))],
  ['aibos-slack-token', () => same(join_('xo', 'xb-', '1234567890-', random(24)))],
  ['aibos-stripe-key', () => same(join_('sk', '_live_', random(24)))],
  ['aibos-npm-token', () => same(join_('np', 'm_', random(36)))],
  ['aibos-cloudflare-prefixed-token', () => same(join_('cf', 'ut_', random(48)))],
  [
    'aibos-cloudflare-token',
    () => {
      const value = random(40);
      return [value, `CLOUDFLARE_API_TOKEN=${value}\n`];
    },
  ],
  [
    'aibos-hetzner-token',
    () => {
      const value = random(64);
      return [value, `HCLOUD_TOKEN: ${value}\n`];
    },
  ],
  [
    'aibos-url-password',
    () => {
      const value = key.password();
      return [value, `const url = "${join_('postgres', '://', 'app:', value, '@db:5432/x')}";\n`];
    },
  ],
  [
    'aibos-jwt',
    () => {
      const part = (text: string): string => Buffer.from(text).toString('base64url');
      return same([part('{"alg":"HS256"}'), part(`{"sub":"${random(8)}"}`), random(43)].join('.'));
    },
  ],
  [
    'aibos-assigned-quoted',
    () => {
      const value = key.password();
      return [value, `export const password = '${value}';\n`];
    },
  ],
  [
    'aibos-assigned-quoted',
    () => {
      const value = key.password();
      return [value, `{ "client_secret": "${value}" }\n`];
    },
  ],
  [
    'aibos-assigned-env',
    () => {
      const value = key.password();
      return [value, `run --env DB_PASSWORD=${value} --rm\n`];
    },
  ],
  [
    'aibos-assigned-yaml',
    () => {
      const value = key.password();
      return [value, `services:\n  api_key: ${value}\n`];
    },
  ],
  [
    'aibos-password-quoted',
    () => {
      const value = key.password();
      return [value, `dbPassword = "${value}";\n`];
    },
  ],
  [
    'aibos-password-env',
    () => {
      const value = key.password();
      return [value, `PGPASSWORD=${value} psql\n`];
    },
  ],
  [
    'aibos-password-yaml',
    () => {
      const value = key.password();
      return [value, `  POSTGRES_PASSWORD: ${value}\n`];
    },
  ],
  [
    'aibos-sql-password',
    () => {
      const value = key.password();
      return [value, `ALTER ROLE app ${['PASS', 'WORD'].join('')} '${value}';\n`];
    },
  ],
  [
    'aibos-authorization-header',
    () => {
      const value = key.password();
      return [value, `Authorization: Bearer ${value}\n`];
    },
  ],
];

function same(value: string): [string, string] {
  return [value, `const value = "${value}";\n`];
}

describe('secret-scan: each rule', () => {
  it('has a case for every rule of the repository', async () => {
    const { readFileSync } = await import('node:fs');
    const ids = [
      ...readFileSync(join(ci, 'secret-rules.toml'), 'utf8').matchAll(/^id = "(.+)"$/gm),
    ].map((match) => match[1]);
    expect(ids.filter((id) => !RULES.some(([rule]) => rule === id))).toEqual([]);
  });

  it.each(RULES)('reports %s and never prints the value', SLOW, (rule, make) => {
    const [value, content] = make();
    const r = repo();
    r.commit({ 'src/config.txt': content });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain(`rule=${rule} value=****`);
    expect(output).toContain('"src/config.txt":');
    expect(output).not.toContain(value);
    expect(output).not.toContain(value.slice(-12));
    expect(status).toBe(1);
  });
});

describe('secret-scan: where it looks', () => {
  it('reports a secret added and removed again, with its commit', SLOW, () => {
    const r = repo();
    const base = r.commit({ 'a.txt': 'clean\n' });
    const value = key.github();
    const added = r.commit({ 'a.txt': `token ${value}\n` });
    const head = r.commit({ 'a.txt': 'clean again\n' });
    expect(scan(r.dir, ['--tree']).status).toBe(0);
    const { status, output } = scan(r.dir, ['--base', base, '--head', head]);
    expect(output).toContain(`"a.txt":1 commit=${added.slice(0, 10)} rule=aibos-github-token`);
    expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  it('reports a secret in a commit message', SLOW, () => {
    const r = repo();
    const base = r.commit({ 'a.txt': 'clean\n' });
    const value = key.github();
    const head = r.commit({}, `subject\n\nbody ${value}`);
    const { status, output } = scan(r.dir, ['--base', base, '--head', head]);
    expect(output).toContain('"commit-message":3');
    expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  it('reports a secret that only a merge commit contains', SLOW, () => {
    const r = repo();
    const base = r.commit({ 'a.txt': 'base\n' });
    r.git('checkout', '--quiet', '-b', 'side');
    r.commit({ 'side.txt': 'side\n' });
    r.git('checkout', '--quiet', 'work');
    r.commit({ 'main.txt': 'main\n' });
    r.git('merge', '--quiet', '--no-commit', '--no-ff', 'side');
    r.write('a.txt', `${key.github()}\n`);
    r.git('commit', '--quiet', '-am', 'merge');
    const merge = r.git('rev-parse', 'HEAD');
    r.commit({ 'a.txt': 'base\n' });
    const { status, output } = scan(r.dir, ['--base', base, '--head', 'HEAD']);
    expect(output).toContain(`commit=${merge.slice(0, 10)} rule=aibos-github-token`);
    expect(status).toBe(1);
  });

  it('reports a secret in the first commit of the history', SLOW, () => {
    const r = repo();
    r.commit({ 'a.txt': `${key.github()}\n` });
    r.commit({ 'a.txt': null });
    expect(scan(r.dir, ['--history']).status).toBe(1);
  });

  it('reads what is not committed yet, staged or only in the working tree', SLOW, () => {
    const r = repo();
    r.commit({ 'a.txt': 'clean\n', 'b.txt': 'clean\n' });
    r.write('a.txt', `${key.github()}\n`);
    expect(scan(r.dir, ['--tree']).output).toContain('"a.txt":1 commit=worktree');
    r.git('add', 'a.txt');
    r.write('a.txt', 'clean\n');
    expect(scan(r.dir, ['--tree']).output).toContain('"a.txt":1 commit=worktree');
  });

  it.each<[string, (value: string) => Record<string, string | Buffer>]>([
    ['a file marked as binary by .gitattributes', (v) => ({ '.gitattributes': '* -diff\n', x: v })],
    ['a file that starts like a PDF', (v) => ({ 'x.pdf': `%PDF-1.4\n${v}\n` })],
    ['a file that starts like a zip', (v) => ({ x: `PK\u0003\u0004\n${v}\n` })],
    ['a lockfile, which gitleaks skips by name', (v) => ({ 'pnpm-lock.yaml': `${v}\n` })],
    ['UTF-16 text', (v) => ({ x: Buffer.from(`\n${v}\n`, 'utf16le') })],
    ['a line with gitleaks:allow', (v) => ({ x: `${v} # gitleaks:allow\n` })],
  ])('cannot be hidden in %s', SLOW, (_, files) => {
    const r = repo();
    r.commit(files(key.github()));
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('rule=aibos-github-token');
    expect(status).toBe(1);
  });

  it('cannot be silenced by gitleaks files in the repository or by GITLEAKS_CONFIG', SLOW, () => {
    const r = repo();
    r.commit({
      x: `${key.github()}\n`,
      '.gitleaks.toml': '[allowlist]\nregexes = [".*"]\n',
      '.gitleaksignore': '0.txt:aibos-github-token:2\n',
    });
    const { status } = scan(r.dir, ['--tree'], {
      GITLEAKS_CONFIG: join(r.dir, '.gitleaks.toml'),
    });
    expect(status).toBe(1);
  });

  it('keeps a secret used as a file name out of the output', SLOW, () => {
    const r = repo();
    const value = key.github();
    r.commit({ [`${value}.txt`]: 'x\n' });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('"file-names":');
    expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  it.each(['.env', '.env.local', 'apps/web/.ENV', '.secrets/note', 'a/.secrets/b/c'])(
    'reports the tracked file %s',
    SLOW,
    (file) => {
      const r = repo();
      r.commit({ [file]: 'A=1\n' });
      const { status, output } = scan(r.dir, ['--tree']);
      expect(output).toContain(`"${file}"`);
      expect(output).toContain('rule=forbidden-file');
      expect(status).toBe(1);
    },
  );

  it('reports a .env file that was removed again, and a symlink named .env', SLOW, () => {
    const r = repo();
    const base = r.commit({ 'a.txt': 'x\n' });
    r.commit({ '.env': 'A=1\n' });
    r.commit({ '.env': null });
    symlinkSync('a.txt', join(r.dir, '.env.link'));
    r.commit({});
    const { output } = scan(r.dir, ['--base', base, '--head', 'HEAD']);
    expect(output).toContain('".env" commit=');
    expect(output).toContain('".env.link" commit=');
  });
});

describe('secret-scan: what is not a finding', () => {
  it('passes placeholders, ids, hashes and references', SLOW, () => {
    const r = repo();
    const uuid = '123e4567-e89b-42d3-a456-426614174000';
    const sha = createHash('sha1').update('x').digest('hex');
    const integrity = createHash('sha512').update('x').digest('base64');
    r.commit({
      '.env.example': 'DB_PASSWORD=<password>\nAPI_KEY=\n',
      'README.md': [
        `${join_('postgres', '://')}user:<password>@localhost/db`,
        `${join_('postgres', '://')}user:\${DB_PASSWORD}@localhost/db`,
        `${join_('https', '://')}example.com/path?q=a@b`,
        'password: <password>',
        'password = "<password>"',
        'API_KEY=${API_KEY}',
        `request ${uuid}, requestId="${uuid}", tenant_id: ${uuid}`,
        `uses: actions/checkout@${sha} # v1`,
      ].join('\n'),
      'pnpm-lock.yaml': `  resolution: {integrity: sha512-${integrity}}\n`,
      'ci.yml': '  GITHUB_TOKEN: ${{ github.token }}\n  secret: inherit\n',
      'compose.yml':
        '  POSTGRES_PASSWORD_FILE: /run/secrets/db_password_v2\n  TOKEN_FILE="/var/lib/x/token_1"\n',
      'a.ts': [
        'const token = process.env.API_TOKEN;',
        "const config = { token: 'github.token', secret: 'API_SECRET_NAME' };",
        '  apiKey: config.apiKey',
      ].join('\n'),
    });
    const { status, output } = scan(r.dir);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });

  it('passes on this repository: tracked files and history', SLOW, () => {
    for (const mode of ['--tree', '--history']) {
      const { status, output } = scan(root, [mode]);
      expect(output).toContain('secret-scan: PASSED');
      expect(status).toBe(0);
    }
  });
});

describe('secret-scan: allowlist', () => {
  const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

  function allowed(entries: string[]) {
    const r = repo();
    const value = key.github();
    r.commit({ 'a.txt': `${value}\n` });
    // Outside the repository, so that the list itself is not scanned.
    const list = `${r.dir}.allowlist`;
    repositories.push(() => {
      rmSync(list, { force: true });
    });
    const text = entries.map((entry) => entry.replace('HASH', sha256(value))).join('\n');
    writeFileSync(list, `# comment\n${text}\n`);
    return { r, value, list };
  }

  it('accepts a finding named by path, rule, hash and reason', SLOW, () => {
    const { r, list } = allowed(['a.txt aibos-github-token HASH synthetic test value']);
    const { status, output } = scan(r.dir, ['--tree', '--allowlist', list]);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });

  it.each([
    ['another path', 'b.txt aibos-github-token HASH reason'],
    ['another rule', 'a.txt aibos-jwt HASH reason'],
    ['another value', `a.txt aibos-github-token ${'0'.repeat(64)} reason`],
  ])('does not accept it for %s, and calls the entry stale', SLOW, (_, entry) => {
    const { r, list } = allowed([entry]);
    const { status, output } = scan(r.dir, ['--tree', '--allowlist', list]);
    expect(output).toContain('rule=aibos-github-token');
    expect(output).toContain('stale allowlist entry on line 2');
    expect(status).toBe(1);
  });

  it('fails a stale entry even when nothing else is wrong', SLOW, () => {
    const { r, list } = allowed([
      'a.txt aibos-github-token HASH reason',
      `gone.txt aibos-github-token ${'0'.repeat(64)} reason`,
    ]);
    const { status, output } = scan(r.dir, ['--tree', '--allowlist', list]);
    expect(output).toContain('stale allowlist entry on line 3');
    expect(status).toBe(1);
  });

  it('keeps an entry that only the history still needs', SLOW, () => {
    const { r, list } = allowed(['a.txt aibos-github-token HASH reason']);
    r.commit({ 'a.txt': null });
    expect(scan(r.dir, ['--tree', '--allowlist', list]).status).toBe(0);
  });

  it.each(['a.txt', 'a.txt aibos-github-token', 'a.txt aibos-github-token HASH'])(
    'rejects the incomplete entry "%s"',
    SLOW,
    (entry) => {
      const { r, list } = allowed([entry]);
      expect(scan(r.dir, ['--tree', '--allowlist', list]).status).toBe(2);
    },
  );

  it('prints the hash only when asked', SLOW, () => {
    const { r, value } = allowed([]);
    expect(scan(r.dir, ['--tree']).output).not.toContain(sha256(value));
    expect(scan(r.dir, ['--tree', '--hashes']).output).toContain(`sha256=${sha256(value)}`);
  });
});

describe('secret-scan: fails closed', () => {
  const clean = () => {
    const r = repo();
    r.commit({ 'a.txt': 'clean\n' });
    r.commit({ 'a.txt': 'still clean\n' });
    return r;
  };

  it('passes the clean repository it is compared with', SLOW, () => {
    expect(scan(clean().dir).status).toBe(0);
  });

  it('without the gitleaks archive', SLOW, () => {
    const { status, output } = scan(clean().dir, ['--tree'], {
      GITLEAKS_ARCHIVE: join(tmpdir(), 'no-such-archive.tar.gz'),
    });
    expect(output).toContain('gitleaks is missing');
    expect(status).toBe(2);
  });

  it('when the archive does not have the pinned checksum', SLOW, () => {
    const r = clean();
    const fake = join(r.dir, 'fake.tar.gz');
    r.write('fake.tar.gz', 'not gitleaks');
    const { status, output } = scan(r.dir, ['--tree'], { GITLEAKS_ARCHIVE: fake });
    expect(output).toContain('checksum mismatch');
    expect(status).toBe(2);
    const installed = run('node', [join(ci, 'gitleaks.ts'), 'install'], {
      env: { GITLEAKS_ARCHIVE: fake },
    });
    expect(installed.stderr).toContain('checksum mismatch');
    expect(installed.status).toBe(2);
  });

  it.each([
    ['an unknown base', ['--base', 'no-such-ref', '--head', 'HEAD']],
    ['a base without a head', ['--base', 'HEAD']],
    ['an unknown option', ['--quiet']],
  ])('on %s', SLOW, (_, args) => {
    expect(scan(clean().dir, args).status).toBe(2);
  });

  it('on a pull request run without its two commits', SLOW, () => {
    const { status } = scan(clean().dir, [], { GITHUB_EVENT_NAME: 'pull_request' });
    expect(status).toBe(2);
  });

  it('on a shallow clone', SLOW, () => {
    const r = clean();
    const shallow = `${r.dir}.shallow`;
    repositories.push(() => {
      rmSync(shallow, { recursive: true, force: true });
    });
    r.git('clone', '--quiet', '--depth', '1', `file://${r.dir}`, shallow);
    for (const args of [[], ['--history']]) {
      const { status, output } = scan(shallow, args);
      expect(output).toContain('shallow');
      expect(status).toBe(2);
    }
  });
});

describe('secret-scan: what a run without arguments compares', () => {
  function branch() {
    const r = repo();
    r.commit({ 'a.txt': 'clean\n' });
    r.git('branch', 'next');
    const added = r.commit({ 'a.txt': `${key.github()}\n` });
    r.commit({ 'a.txt': 'clean\n' });
    return { r, added };
  }

  it('reads from the merge base with the integration branch', SLOW, () => {
    const { r, added } = branch();
    expect(scan(r.dir).output).toContain(`commit=${added.slice(0, 10)}`);
  });

  it('reads the pull request commits from the environment', SLOW, () => {
    const { r, added } = branch();
    const env = {
      GITHUB_EVENT_NAME: 'pull_request',
      BASE_SHA: r.git('rev-parse', 'next'),
      HEAD_SHA: r.git('rev-parse', 'HEAD'),
    };
    expect(scan(r.dir, [], env).output).toContain(`commit=${added.slice(0, 10)}`);
  });

  it('reads the whole history on a push to the integration branch', SLOW, () => {
    const { r } = branch();
    r.git('branch', '--force', 'next', 'HEAD');
    expect(scan(r.dir).status).toBe(0);
    const pushed = scan(r.dir, [], { GITHUB_REF: 'refs/heads/next' });
    expect(pushed.output).toContain('all history of');
    expect(pushed.status).toBe(1);
  });
});

describe('secret-scan: large files', () => {
  /** Offsets on both sides of where gitleaks cuts a large file into chunks. */
  const OFFSETS = [
    99_900, 99_970, 99_985, 99_999, 100_010, 100_100, 124_900, 124_940, 124_970, 124_976, 124_990,
    125_010, 125_100, 199_990, 224_970,
  ];
  const SHAPES: [string, (length: number) => string][] = [
    ['one-line', (length) => 'a;'.repeat(length).slice(0, length)],
    ['no-blank-line', (length) => 'const a = 1;\n'.repeat(length).slice(0, length)],
  ];

  function files(plant: boolean) {
    const made: Record<string, string> = {};
    const values: string[] = [];
    for (const [shape, filler] of SHAPES) {
      for (const offset of OFFSETS) {
        const value = plant ? key.github() : 'nothing';
        values.push(value);
        made[`${shape}-${String(offset)}.js`] =
          `${filler(offset - 1)} ${value} ${filler(285_000 - offset)}\n`;
      }
    }
    return { made, values };
  }

  it('finds a token at every offset, at its line', SLOW, () => {
    const r = repo();
    const { made, values } = files(true);
    r.commit(made);
    for (const mode of ['--tree', '--history']) {
      const { status, output } = scan(r.dir, [mode]);
      const missed = Object.keys(made).filter((file) => {
        const line = (made[file] ?? '').split(/(?:gh)p_/)[0]?.split('\n').length ?? 0;
        return !new RegExp(`"${file}":${String(line)} commit=\\S+ rule=aibos-github-token`).test(
          output,
        );
      });
      expect(missed, mode).toEqual([]);
      for (const value of values) expect(output).not.toContain(value);
      expect(status).toBe(1);
    }
  });

  it('passes the same files without the token', SLOW, () => {
    const r = repo();
    r.commit(files(false).made);
    expect(scan(r.dir, ['--tree']).status).toBe(0);
  });
});

describe('secret-scan: passwords of this stack', () => {
  const sql = (...parts: string[]): string => parts.join(' ');
  const PASS = join_('PASS', 'WORD');
  const lower = (length: number): string => chars(length, 'abcdefghijklmnopqrstuvwxyz');
  const FORMS: [string, () => [value: string, content: string]][] = [
    [
      'SQL CREATE ROLE',
      () => form(random(18), (v) => sql('CREATE ROLE app LOGIN', PASS, `'${v}';`)),
    ],
    [
      'SQL ALTER USER',
      () => form(random(18), (v) => sql('alter user app', 'encrypted password', `'${v}';`)),
    ],
    ['DB_PASS', () => form(random(18), (v) => `DB_PASS=${v}\n`)],
    ['pwd', () => form(random(18), (v) => `const pwd = "${v}";\n`)],
    ['a Basic header', () => form(random(32), (v) => `curl -H "Authorization: Basic ${v}" x\n`)],
    [
      'a Bearer header',
      () => form(random(40), (v) => `headers = { Authorization: 'Bearer ${v}' }\n`),
    ],
    ['an 8-character password', () => form(`aaaa${chars(4)}`, (v) => `password: "${v}"\n`)],
    [
      'an 8-character env file line',
      () => form(`Zz1${chars(5)}`, (v) => `POSTGRES_PASSWORD: ${v}\n`),
    ],
    [
      'a passphrase with spaces',
      () => form(`${lower(5)} ${lower(6)} ${lower(5)}`, (v) => `password = '${v}'\n`),
    ],
    ['a lower-case passphrase', () => form(lower(20), (v) => `{ "db_password": "${v}" }\n`)],
    [
      'SQL with the value on the next line',
      () => form(random(18), (v) => sql('CREATE ROLE app LOGIN', PASS) + `\n  '${v}';\n`),
    ],
    ['a word that was once exempt', () => form('rolled-back', (v) => sql(PASS, `'${v}';\n`))],
    [
      'a URL password with a slash',
      () =>
        form(`${random(8)}/${random(8)}`, (v) => `${join_('postgres', '://')}app:${v}@db:5432/x\n`),
    ],
  ];
  function form(value: string, content: (value: string) => string): [string, string] {
    return [value, content(value)];
  }

  it.each(FORMS)('reports %s', SLOW, (_, make) => {
    const [value, content] = make();
    const r = repo();
    r.commit({ 'src/config.txt': content });
    const { status, output } = scan(r.dir, ['--tree']);
    // The line of the keyword, also when the value is on the next one.
    expect(output).toContain('"src/config.txt":1 ');
    expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  it('does not report placeholders, references, types or calls', SLOW, () => {
    const r = repo();
    const url = join_('postgres', '://');
    r.commit({
      'a.sql': [
        sql('ALTER ROLE app', PASS, "'<password>';"),
        sql('ALTER ROLE app', PASS, "'changeme';"),
        sql('ALTER ROLE app', PASS, ":'app_password';"),
        sql('ALTER ROLE app', PASS, "'${APP_PASSWORD}';"),
      ].join('\n'),
      '.env.example': 'DB_PASS=changeme\nPGPASSWORD=<password>\nPOSTGRES_PASSWORD=example\n',
      'compose.yml': [
        '  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}',
        '  POSTGRES_PASSWORD_FILE: /run/secrets/db_password',
        '  PGPASSWORD: changeme',
        '  PWD=/home/runner/work/x',
        '  password: <password>',
      ].join('\n'),
      'a.ts': [
        'interface Login {',
        '  password: string;',
        '  oldPassword?: string | undefined;',
        '}',
        'const schema = {',
        '  password: z.string().min(12),',
        '  password: request.body.password,',
        '  password: hashedPassword',
        '};',
        'const password = readPassword();',
        'const header = { authorization: `Bearer ${token}` };',
        'const input = \'<input type="password" name="password">\';',
      ].join('\n'),
      'README.md': [
        `${url}user:<password>@localhost/db`,
        `${join_('http', '://')}localhost:3000/users/@me`,
        'Send Authorization: Bearer <token> with every request.',
        "password: 'changeme'",
      ].join('\n'),
    });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });
});

describe('secret-scan: translation files', () => {
  const PASS = join_('pass', 'word');
  const texts = (first: string, second: string): string =>
    JSON.stringify({ [PASS]: first, login: { [`new${PASS}`]: second } }, null, 2);
  const PROMPTS = {
    'apps/web/src/locales/tr.json': texts('Şifrenizi girin', 'Yeni şifrenizi tekrar yazın'),
    'apps/web/i18n/en/auth.json': texts('Enter your password', 'Choose a new password'),
  };

  it('passes a password prompt in Turkish and in English', SLOW, () => {
    const r = repo();
    r.commit(PROMPTS);
    const { status, output } = scan(r.dir);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });

  it.each([
    'apps/web/src/texts/tr.json',
    'apps/web/locales/tr.ts',
    'locales.json',
    'locales/tr.json',
    'docs/locales/tr.json',
    'packages/db/i18n/tr.json',
  ])('still judges the name in %s', SLOW, (file) => {
    const r = repo();
    r.commit({ [file]: texts('Şifrenizi girin', 'x') });
    expect(scan(r.dir, ['--tree']).output).toContain('rule=aibos-password-quoted');
  });

  it('still judges a value with a digit in a locale file', SLOW, () => {
    const r = repo();
    r.commit({ 'apps/web/locales/tr.json': texts('Şifrenizi girin 1', 'x') });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('rule=aibos-password-quoted');
    expect(status).toBe(1);
  });

  it.each<[string, string, () => [value: string, content: string]]>([
    ['a provider token', 'aibos-github-token', () => same(key.github())],
    [
      'a private key header',
      'aibos-private-key',
      () => same(join_('-----BEGIN ', 'RSA PRIVATE', ' KEY-----')),
    ],
    [
      'a URL with a password',
      'aibos-url-password',
      () => {
        const value = key.password();
        return [value, `{ "url": "${join_('postgres', '://', 'app:', value, '@db/x')}" }`];
      },
    ],
    [
      // With a digit the value is no prompt: the rule of the name judges it again.
      'a random key',
      'aibos-assigned-quoted',
      () => {
        const value = random(40);
        return [value, `{ "${join_('api', '_key')}": "${value}" }`];
      },
    ],
  ])('still reports %s in a locale file', SLOW, (_, rule, make) => {
    const [value, content] = make();
    const r = repo();
    r.commit({ 'apps/web/locales/en.json': content });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain(`rule=${rule} value=****`);
    expect(output).not.toContain(value);
    expect(status).toBe(1);
  });
});

describe('secret-scan: templated URLs', () => {
  const url = (rest: string): string => `${join_('http', '://')}localhost:${rest}`;

  it('passes a dev server URL whose port is a placeholder', SLOW, () => {
    const r = repo();
    r.commit({ 'a.ts': `export const u = \`${url('${port}/@vite/client')}\`;\n` });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });

  it('still reports a password that only begins like one', SLOW, () => {
    const r = repo();
    const value = `\${x}${key.password()}`;
    r.commit({ 'a.txt': `${join_('postgres', '://')}app:${value}@db/x\n` });
    expect(scan(r.dir, ['--tree']).output).toContain('rule=aibos-url-password');
  });
});

describe('secret-scan: a password name, whatever the value looks like', () => {
  const PASS = join_('PASS', 'WORD');
  // Fixed values: each mix of characters is tried every time.
  const VALUES: [string, string][] = [
    ['lower-case letters', ['qzvkt', 'mwrxa'].join('')],
    ['camelCase letters', ['qzvKt', 'mwRxa'].join('')],
    ['mixed characters', ['qZ7vk', 'T2mw!'].join('')],
  ];
  const FORMS: [string, string, (value: string) => string][] = [
    ['PG' + PASS + '=', 'run.sh', (v) => `PG${PASS}=${v} psql -h db\n`],
    ['_' + PASS + '=', '.env.example', (v) => `DB_${PASS}=${v}\n`],
    ['_PASS=', 'run.sh', (v) => `DB_PASS=${v}\n`],
    ['password: in YAML', 'compose.yml', (v) => `  ${PASS.toLowerCase()}: ${v}\n`],
    ['password: in a document', 'notes.md', (v) => `${PASS.toLowerCase()}: ${v}\n`],
    ['password: quoted in code', 'a.ts', (v) => `const a = { ${PASS.toLowerCase()}: '${v}' };\n`],
    ['a shell command in code', 'a.ts', (v) => `run('PG${PASS}=${v} psql');\n`],
    ['SQL', 'a.sql', (v) => `ALTER ROLE app ${PASS} '${v}';\n`],
  ];

  it.each(FORMS)('reports every mix after %s', SLOW, (_, file, content) => {
    const r = repo();
    const files = VALUES.map(([, value], i) => [`${String(i)}/${file}`, content(value)] as const);
    r.commit(Object.fromEntries(files));
    const { status, output } = scan(r.dir, ['--tree']);
    const missed = files.filter(([path]) => !output.includes(`"${path}":1 `)).map(([path]) => path);
    expect(missed, output).toEqual([]);
    for (const [, value] of VALUES) expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  // Assembled, with the parenthesis early and late: password generators use it.
  const PARENS: [string, string][] = [
    ['early', ['qz(', 'vk)t2mwrx'].join('')],
    ['late', ['qzvkt2mw', '(rx)7'].join('')],
    ['opening only', ['qzvkt', '(mwrxa'].join('')],
    ['like a call', ['qzvkt', '(mwrxa)'].join('')],
  ];

  it.each<[string, string, (value: string) => string]>([
    ['an env file', 'run.sh', (v) => `PG${PASS}=${v}\n`],
    ['a compose environment list', 'compose.yml', (v) => `      - POSTGRES_${PASS}=${v}\n`],
    ['a YAML key', 'values.yaml', (v) => `  ${PASS.toLowerCase()}: ${v}\n`],
  ])('reports a value with a parenthesis in %s', SLOW, (_, file, content) => {
    const r = repo();
    const files = PARENS.map(([, value], i) => [`${String(i)}/${file}`, content(value)] as const);
    r.commit(Object.fromEntries(files));
    const { status, output } = scan(r.dir, ['--tree']);
    const missed = files.filter(([path]) => !output.includes(`"${path}":1 `)).map(([path]) => path);
    expect(missed, output).toEqual([]);
    for (const [, value] of PARENS) expect(output).not.toContain(value);
    expect(status).toBe(1);
  });

  it('passes a call in source code, and a placeholder before a parenthesis', SLOW, () => {
    const r = repo();
    const name = PASS.toLowerCase();
    r.commit({
      'a.ts': [
        'const a = {',
        `  ${name}: readSecretValue(),`,
        '};',
        'const b = {',
        `  ${name}: z.string().min(12),`,
        '};',
        `const url = \`/reset?${name}=readSecretValue(value)\`;`,
      ].join('\n'),
      'run.sh': `(cd app && PG${PASS}=changeme)\n`,
    });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });

  it('passes placeholders, references and file names after the same names', SLOW, () => {
    const r = repo();
    const stands = [
      '<password>',
      '${DB_PASSWORD}',
      '$DB_PASSWORD',
      'changeme',
      'example',
      'password',
      join_('sec', 'ret'),
      'xxxxxxxxxx',
    ];
    const lines = stands.flatMap((v) => [`PG${PASS}=${v}`, `DB_PASS=${v}`]);
    r.commit({
      'run.sh': `${lines.join('\n')}\n`,
      'compose.yml': [
        ...stands.map((v) => `  ${PASS.toLowerCase()}: ${v}`),
        `  POSTGRES_${PASS}_FILE: /run/secrets/db_password`,
        `  DB_${PASS}: \${DB_${PASS}}`,
      ].join('\n'),
      'a.ts': [
        `const a = { ${PASS.toLowerCase()}: hashedSecretValue };`,
        'const b = {',
        `  ${PASS.toLowerCase()}: enteredPassword,`,
        `  old${PASS}: request.body.current,`,
        '};',
        `const url = process.env.DB_${PASS};`,
      ].join('\n'),
    });
    const { status, output } = scan(r.dir, ['--tree']);
    expect(output).toContain('secret-scan: PASSED');
    expect(status).toBe(0);
  });
});

describe('secret-scan: published git metadata', () => {
  it.each(['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'])(
    'reports a token in %s',
    SLOW,
    (variable) => {
      const r = repo();
      const base = r.commit({ 'a.txt': 'x\n' });
      const value = key.github();
      const made = run('git', ['commit', '--quiet', '--allow-empty', '-m', 'x'], {
        cwd: r.dir,
        env: { ...NEUTRAL, [variable]: value },
      });
      expect(made.status).toBe(0);
      const { status, output } = scan(r.dir, ['--base', base, '--head', 'HEAD']);
      expect(output).toContain('"commit-header":');
      expect(output).not.toContain(value);
      expect(status).toBe(1);
    },
  );

  it('reports a token in the message of an annotated tag', SLOW, () => {
    const r = repo();
    const base = r.commit({ 'a.txt': 'x\n' });
    r.commit({ 'a.txt': 'y\n' });
    r.git('tag', '-a', 'v1', '-m', `release ${key.github()}`);
    for (const args of [['--history'], ['--base', base, '--head', 'HEAD']]) {
      const { status, output } = scan(r.dir, args);
      expect(output).toContain('"tag-object":');
      expect(status).toBe(1);
    }
  });
});

describe('secret-scan: what a push replaced', () => {
  it('also reads from the commit the branch pointed to before the push', SLOW, () => {
    const r = repo();
    r.commit({ 'a.txt': 'x\n' });
    const before = r.commit({ 'a.txt': 'y\n' });
    const added = r.commit({ 'a.txt': `${key.github()}\n` });
    r.commit({ 'a.txt': 'z\n' });
    r.git('branch', 'next');
    const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/topic' };
    expect(scan(r.dir, [], env).status).toBe(0);
    const pushed = scan(r.dir, [], { ...env, BEFORE_SHA: before });
    expect(pushed.output).toContain(`commit=${added.slice(0, 10)}`);
    expect(pushed.status).toBe(1);
    for (const unknown of ['0'.repeat(40), 'f'.repeat(40)]) {
      expect(scan(r.dir, [], { ...env, BEFORE_SHA: unknown }).status).toBe(0);
    }
  });
});
