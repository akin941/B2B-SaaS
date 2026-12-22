/**
 * Finds secrets in what this repository publishes. The repository is public: a secret added and
 * removed again is still public, so every commit of the range is read, not only the final tree.
 *
 * Usage: secret-scan.ts [--tree] [--base <ref> --head <ref>] [--history] [--hashes]
 *        [--allowlist <file>]
 * Without --tree, --base/--head or --history: the tracked files and the range of git-range.ts.
 *
 * The script reads the content out of git itself (blobs, commit messages) into neutrally named
 * files and lets the pinned gitleaks read those, so that .gitattributes, merge commits,
 * .gitleaksignore, `gitleaks:allow` comments and gitleaks' path allowlists cannot hide anything.
 * A value is never printed. Exit: 0 clean, 1 findings, 2 the scan could not be done.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  commitsOf,
  describeRange,
  git,
  gitList,
  type Range,
  replacedBy,
  resolveRange,
} from './git-range.ts';
import { extractGitleaks } from './gitleaks.ts';

const RULES = join(import.meta.dirname, 'secret-rules.toml');
const ALLOWLIST = join(import.meta.dirname, 'secret-allowlist.txt');
const MESSAGE = 'commit-message';

/**
 * gitleaks reads a large file in chunks of 100 kB and misses a value that lies across two of them.
 * So it gets pieces it reads whole, overlapping by more than the longest value looked for.
 */
const PIECE = 48 * 1024;
const OVERLAP = 8 * 1024;
const DELIMITERS = ['\n', ' ', ';', ',', '"', "'"];

/**
 * Translation files of the product name a field "password" and give it a sentence. There the rules
 * that judge a value by its name alone are off for a value without a digit; every other rule,
 * gitleaks' own included, still reads them.
 */
const LOCALE = /^(apps|modules)\/(.*\/)?(locales|i18n)\/.*\.json$/;
const NAME_RULES = new Set(
  [
    'assigned-quoted',
    'assigned-env',
    'assigned-yaml',
    'password-quoted',
    'password-env',
    'password-yaml',
  ].map((rule) => `aibos-${rule}`),
);

/**
 * In source code an unquoted value after a password name can be an expression:
 * `password: hashedPassword` names a variable, `password: readPassword()` calls a function.
 * Everywhere else (YAML, env files, scripts, documents) it is the value itself, parentheses
 * included.
 */
const SOURCE = /\.[cm]?[jt]sx?$/;
const CALL = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\(/;
const NAME = /^(?:[a-z]+(?:[A-Z][a-z]+)+|[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+)[,;)]*$/;

function isExpression(rule: string, value: string): boolean {
  if (rule === 'aibos-password-env') return CALL.test(value);
  return rule === 'aibos-password-yaml' && (CALL.test(value) || NAME.test(value));
}

interface Item {
  path: string;
  /** Commit the content comes from, or "worktree" for the tracked files. */
  commit: string;
  content: Buffer;
}

/** The last delimiter in [from, to), a line break first; `to` if there is none. */
function boundary(content: Buffer, from: number, to: number): number {
  for (const delimiter of DELIMITERS) {
    const at = content.lastIndexOf(delimiter, to - 1);
    if (at >= from) return at + 1;
  }
  return to;
}

/** The content in pieces, each with the number of lines before it. */
function pieces(content: Buffer): [linesBefore: number, piece: Buffer][] {
  const found: [number, Buffer][] = [];
  let start = 0;
  let lines = 0;
  for (;;) {
    if (content.length - start <= PIECE) {
      found.push([lines, content.subarray(start)]);
      return found;
    }
    const end = boundary(content, start + PIECE - OVERLAP, start + PIECE);
    found.push([lines, content.subarray(start, end)]);
    const next = boundary(content, end - 2 * OVERLAP, end - OVERLAP);
    for (
      let at = content.indexOf(10, start);
      at !== -1 && at < next;
      at = content.indexOf(10, at + 1)
    ) {
      lines += 1;
    }
    start = next;
  }
}

interface Finding {
  path: string;
  commit: string;
  line: number;
  rule: string;
  hash: string;
  value: string;
}

function forbiddenName(path: string): boolean {
  const parts = path.toLowerCase().split('/');
  const name = parts.pop() ?? '';
  return (name.startsWith('.env') && name !== '.env.example') || parts.includes('.secrets');
}

/** Blob ids read in one git process, in the order asked. */
function blobs(ids: string[]): Buffer[] {
  if (ids.length === 0) return [];
  const out = git(['cat-file', '--batch'], `${ids.join('\n')}\n`);
  let at = 0;
  return ids.map((id) => {
    const end = out.indexOf('\n', at);
    const [, type, size] = out.toString('utf8', at, end).split(' ');
    if (type !== 'blob') throw new Error(`cannot read the object ${id}`);
    at = end + 1 + Number(size) + 1;
    return out.subarray(end + 1, at - 1);
  });
}

/** Files a commit adds or changes, as path -> blob. A merge: what differs from every parent. */
function changed(commit: string, parents: string[]): Map<string, string> {
  const against = (parent: string | undefined): Map<string, string> => {
    const fields = gitList([
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--no-commit-id',
      '--root',
      ...(parent === undefined ? [commit] : [parent, commit]),
    ]);
    const files = new Map<string, string>();
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [, mode, , id, status] = (fields[i] ?? '').split(' ');
      // A deletion adds nothing; a submodule entry has no content here.
      if (status !== 'D' && mode !== '160000') files.set(fields[i + 1] ?? '', id ?? '');
    }
    return files;
  };
  const [first, ...others] = parents.length === 0 ? [undefined] : parents;
  const files = against(first);
  for (const parent of others) {
    const also = against(parent);
    for (const path of files.keys()) if (!also.has(path)) files.delete(path);
  }
  return files;
}

/** Annotated tags that point at one of the commits: tagger and message. */
function tagItems(commits: Set<string>): Item[] {
  const format = '--format=%(objecttype) %(objectname) %(*objectname)';
  return git(['for-each-ref', format, 'refs/tags'])
    .toString()
    .split('\n')
    .flatMap((line) => {
      const [type, tag = '', target = ''] = line.split(' ');
      if (type !== 'tag' || !commits.has(target)) return [];
      return [{ path: 'tag-object', commit: target, content: git(['cat-file', 'tag', tag]) }];
    });
}

function historyItems(range: Range): Item[] {
  const found = new Map<string, { path: string; commit: string; id: string }>();
  const before = replacedBy(range.head);
  const commits = [...new Set([...commitsOf(range), ...(before ? commitsOf(before) : [])])];
  const items = tagItems(new Set(commits));
  for (const commit of commits) {
    const object = git(['cat-file', 'commit', commit]);
    const header = object.toString('utf8', 0, object.indexOf('\n\n'));
    // Author and committer are published as much as the message is.
    items.push({ path: 'commit-header', commit, content: Buffer.from(header) });
    items.push({
      path: MESSAGE,
      commit,
      content: object.subarray(object.indexOf('\n\n') + 2),
    });
    const parents = [...header.matchAll(/^parent ([0-9a-f]+)$/gm)].map((match) => match[1] ?? '');
    const files = changed(commit, parents);
    // A file name is published too.
    if (files.size > 0) {
      items.push({
        path: 'file-names',
        commit,
        content: Buffer.from([...files.keys()].join('\n')),
      });
    }
    for (const [path, id] of files) found.set(`${id} ${path}`, { path, commit, id });
  }
  const list = [...found.values()];
  const contents = blobs(list.map((entry) => entry.id));
  return items.concat(
    list.map(({ path, commit }, i) => ({ path, commit, content: contents[i] as Buffer })),
  );
}

/** The tracked files: as staged, and as they are in the working tree. */
function treeItems(): Item[] {
  const top = git(['rev-parse', '--show-toplevel']).toString().trim();
  const entries = gitList(['-C', top, 'ls-files', '-s', '-z']).map((line) => {
    const [meta = '', path = ''] = line.split('\t');
    const [mode, id = ''] = meta.split(' ');
    return { mode, id, path };
  });
  const files = entries.filter((entry) => entry.mode !== '160000');
  const staged = blobs(files.map((entry) => entry.id));
  const items: Item[] = [];
  for (const [i, { path }] of files.entries()) {
    const content = staged[i] as Buffer;
    items.push({ path, commit: 'worktree', content });
    const file = join(top, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) continue;
    const now = stat.isSymbolicLink() ? Buffer.from(readlinkSync(file)) : readFileSync(file);
    if (!now.equals(content)) items.push({ path, commit: 'worktree', content: now });
  }
  const names = Buffer.from(files.map((entry) => entry.path).join('\n'));
  items.push({ path: 'file-names', commit: 'worktree', content: names });
  return items;
}

interface Raw {
  RuleID: string;
  StartLine: number;
  Secret: string;
  File: string;
}

/** Runs gitleaks with the repository's own rules and again with its default rules. */
function detect(items: Item[]): Finding[] {
  const work = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  try {
    const binary = extractGitleaks(work);
    const input = join(work, 'input');
    mkdirSync(input);
    const owners: { item: Item | undefined; linesBefore: number }[] = [];
    const add = (item: Item | undefined, content: Buffer): void => {
      for (const [linesBefore, piece] of pieces(content)) {
        // The first line keeps gitleaks from taking a file for an archive or a picture by its
        // first bytes and skipping it.
        const name = `${String(owners.push({ item, linesBefore }) - 1)}.txt`;
        writeFileSync(join(input, name), Buffer.concat([Buffer.from('#\n'), piece]));
      }
    };
    for (const item of items) {
      add(item, item.content);
      // NUL bytes split UTF-16 text into single characters.
      if (item.content.includes(0)) {
        add(item, Buffer.from(item.content.filter((byte) => byte !== 0)));
      }
    }
    // Both runs must find this: an engine that reads nothing must not read as "clean".
    const canary = `ghp_${randomBytes(48).toString('base64').replace(/\W/g, '').slice(0, 36)}`;
    add(undefined, Buffer.from(`github_token = "${canary}"\n`));

    const findings = new Map<string, Finding>();
    const covered = new Set<string>();
    for (const config of [['--config', RULES], []]) {
      const run = spawnSync(
        binary,
        [
          'dir',
          'input',
          ...config,
          '--no-banner',
          '--ignore-gitleaks-allow',
          '--exit-code',
          '10',
          '--report-format',
          'json',
          '--report-path',
          '-',
          '--log-level',
          'error',
        ],
        {
          // Away from the repository, with no GITLEAKS_* variable: nothing else configures it.
          cwd: work,
          env: { PATH: process.env['PATH'] ?? '', HOME: work },
          encoding: 'utf8',
          maxBuffer: 1024 * 1024 * 1024,
        },
      );
      if (run.status !== 0 && run.status !== 10) {
        throw new Error(`gitleaks failed (${String(run.status)}): ${run.stderr.trim()}`);
      }
      const report = JSON.parse(run.stdout) as Raw[];
      let canaryFound = false;
      const own = config.length > 0;
      for (const raw of report) {
        const owner = owners[Number(/(\d+)\.txt$/.exec(raw.File)?.[1])];
        if (raw.Secret === canary) canaryFound = true;
        if (!owner?.item || raw.Secret === canary) continue;
        const { item, linesBefore } = owner;
        const prompt = NAME_RULES.has(raw.RuleID) && !/\d/.test(raw.Secret);
        if (prompt && LOCALE.test(item.path)) continue;
        if (SOURCE.test(item.path) && isExpression(raw.RuleID, raw.Secret)) continue;
        const line = linesBefore + Math.max(1, raw.StartLine - 1);
        const hash = createHash('sha256').update(raw.Secret).digest('hex');
        const where = `${item.commit} ${hash} ${item.path}`;
        // What a rule of the repository already reports is not reported twice.
        if (!own && covered.has(where)) continue;
        if (own) covered.add(where);
        findings.set(`${where} ${raw.RuleID} ${String(line)}`, {
          path: item.path,
          commit: item.commit,
          line,
          rule: raw.RuleID,
          hash,
          value: raw.Secret,
        });
      }
      if (!canaryFound)
        throw new Error('gitleaks did not find the canary; the scan proves nothing');
    }
    return [...findings.values()];
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

interface Entry {
  line: number;
  path: string;
  rule: string;
  hash: string;
}

function readAllowlist(file: string): Entry[] {
  const entries: Entry[] = [];
  for (const [index, text] of readFileSync(file, 'utf8').split('\n').entries()) {
    if (text.trim() === '' || text.startsWith('#')) continue;
    const match = /^(\S+)[ \t]+([a-z0-9-]+)[ \t]+([0-9a-f]{64})[ \t]+(\S.*)$/.exec(text);
    if (!match) {
      throw new Error(
        `allowlist line ${String(index + 1)} is not "<path> <rule> <sha256> <reason>"`,
      );
    }
    const [, path = '', rule = '', hash = ''] = match;
    entries.push({ line: index + 1, path, rule, hash });
  }
  return entries;
}

const matches = (entry: Entry, finding: Finding): boolean =>
  entry.path === finding.path && entry.rule === finding.rule && entry.hash === finding.hash;

function main(): void {
  const { values } = parseArgs({
    options: {
      tree: { type: 'boolean' },
      base: { type: 'string' },
      head: { type: 'string' },
      history: { type: 'boolean' },
      hashes: { type: 'boolean' },
      allowlist: { type: 'string' },
    },
  });
  const explicit = values.base !== undefined || values.head !== undefined;
  if (explicit && values.history) throw new Error('--history excludes --base and --head');
  const automatic = !values.tree && !explicit && !values.history;
  const tree = automatic || values.tree === true;
  let range: Range | undefined;
  if (automatic || explicit) range = resolveRange(values.base, values.head);
  if (values.history) {
    resolveRange('HEAD', 'HEAD'); // refuses a shallow clone
    range = { kind: 'history', head: git(['rev-parse', 'HEAD']).toString().trim() };
  }

  const allowlist = readAllowlist(values.allowlist ?? ALLOWLIST);
  const items = [...(tree ? treeItems() : []), ...(range ? historyItems(range) : [])];
  const findings = detect(items);
  const open = findings.filter((finding) => !allowlist.some((entry) => matches(entry, finding)));

  // An entry is stale only if the tracked files and the whole history no longer need it.
  let stale: Entry[] = [];
  if (allowlist.length > 0) {
    resolveRange('HEAD', 'HEAD');
    const head = git(['rev-parse', 'HEAD']).toString().trim();
    const all = detect([...treeItems(), ...historyItems({ kind: 'history', head })]);
    stale = allowlist.filter((entry) => !all.some((finding) => matches(entry, finding)));
  }

  const names = items.map((item) => item.path).filter(forbiddenName);
  const forbidden = [...new Set(names)].map((path) => ({
    path,
    commit: items.find((item) => item.path === path)?.commit ?? '',
  }));

  const scope = [tree ? 'tracked files' : '', range ? describeRange(range) : '']
    .filter(Boolean)
    .join(' and ');
  const total = open.length + forbidden.length;
  if (total === 0 && stale.length === 0) {
    console.log(`secret-scan: PASSED (${scope}; ${String(items.length)} pieces of content)`);
    return;
  }
  // Nothing printed may carry a found value, not even a file name.
  const show = (text: string): string => {
    let safe = text;
    for (const { value } of findings) safe = safe.replaceAll(value, '****');
    return JSON.stringify(safe);
  };
  const short = (commit: string): string => commit.slice(0, 10);
  console.error(`secret-scan: FAILED (${scope})`);
  for (const { path, commit, line, rule, hash } of open) {
    console.error(
      `  ${show(path)}:${String(line)} commit=${short(commit)} rule=${rule} value=****` +
        (values.hashes ? ` sha256=${hash}` : ''),
    );
  }
  for (const { path, commit } of forbidden) {
    console.error(`  ${show(path)} commit=${short(commit)} rule=forbidden-file`);
  }
  for (const { line, path, rule } of stale) {
    console.error(`  stale allowlist entry on line ${String(line)}: ${show(path)} ${rule}`);
  }
  if (total > 0) {
    console.error(
      'A secret that reached a commit must be revoked, even if a later commit removes it.\n' +
        'False positive? See docs/process/CI_GATES.md (--hashes prints what the entry needs).',
    );
  }
  process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`secret-scan: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
