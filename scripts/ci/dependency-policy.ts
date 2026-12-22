/**
 * The dependency policy of docs/process/CI_GATES.md: environment, pnpm settings, specifiers,
 * lockfile, licences and, when a manifest or the lockfile changed, known vulnerabilities.
 * Usage: dependency-policy.ts [--base <ref> --head <ref>] [--audit]
 * Run at the repository root. Exit: 0 clean, 1 violations, 2 the check could not be done.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { isMap, isScalar, parse, parseAllDocuments, parseDocument } from 'yaml';
import { commitsOf, describeRange, git, gitList, type Range, resolveRange } from './git-range.ts';
import { guardedVariables } from './pnpm-env.ts';

type Json = Record<string, unknown>;

const LICENSES = 'scripts/ci/license-allowlist.json';
const EXCEPTIONS = 'scripts/ci/audit-exceptions.txt';
const WORKSPACE = 'pnpm-workspace.yaml';
const LOCKFILE = 'pnpm-lock.yaml';
const NPM = 'https://registry.npmjs.org/';
const MINIMUM_AGE_MINUTES = 4320;
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

const REQUIRED: Json = {
  saveExact: true,
  minimumReleaseAgeStrict: true,
  strictDepBuilds: true,
  blockExoticSubdeps: true,
  trustPolicy: 'no-downgrade',
};

/**
 * Checked in the file only: pnpm itself sets it to false for everything a script starts.
 * Otherwise `pnpm run` installs first and repairs the lockfile it should have been judged by.
 */
const FILE_ONLY: Json = { verifyDepsBeforeRun: 'error' };

/** Keys that weaken or bypass a rule of this check, whatever their value. */
const FORBIDDEN = [
  'auditConfig',
  'configDependencies',
  'dangerouslyAllowAllBuilds',
  'globalPnpmfile',
  'minimumReleaseAgeExclude',
  'minimumReleaseAgeIgnoreMissingTime',
  'neverBuiltDependencies',
  'onlyBuiltDependencies',
  'pnpmfile',
  'registries',
  'registry',
  'trustLockfile',
  'trustPolicyExclude',
  'trustPolicyIgnoreAfter',
];

const problems: string[] = [];
const fail = (section: string, text: string): void => {
  problems.push(`${section}: ${text}`);
};

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function pnpm(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr, error } = spawnSync('pnpm', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (error) throw error;
  return { status, stdout, stderr };
}

function json(args: string[]): unknown {
  const { status, stdout, stderr } = pnpm(args);
  if (status !== 0) throw new Error(`pnpm ${args.join(' ')} failed: ${stderr.trim()}`);
  return JSON.parse(stdout);
}

/** Tracked files and new files that are not ignored. */
const files = (): string[] =>
  gitList(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).filter((file) =>
    existsSync(file),
  );

function checkSettings(): void {
  const text = readFileSync(WORKSPACE, 'utf8');
  const settings = parse(text) as Json;
  const effective = json(['config', 'list', '--json']) as Json;
  const age = (value: unknown): boolean =>
    typeof value === 'number' && value >= MINIMUM_AGE_MINUTES;
  for (const [where, values] of [
    [WORKSPACE, settings],
    ['the effective pnpm configuration', effective],
  ] as const) {
    if (!age(values['minimumReleaseAge'])) {
      fail(
        'settings',
        `${where}: minimumReleaseAge must be at least ${String(MINIMUM_AGE_MINUTES)}`,
      );
    }
    for (const [key, expected] of Object.entries(REQUIRED)) {
      if (values[key] !== expected) {
        fail('settings', `${where}: ${key} must be ${JSON.stringify(expected)}`);
      }
    }
  }
  for (const [key, expected] of Object.entries(FILE_ONLY)) {
    if (settings[key] !== expected) {
      fail('settings', `${WORKSPACE}: ${key} must be ${JSON.stringify(expected)}`);
    }
  }
  for (const key of FORBIDDEN) {
    if (settings[key] !== undefined) fail('settings', `${WORKSPACE}: ${key} is not allowed`);
    // pnpm always reports these two; their default is what is allowed.
    if (key !== 'registry' && key !== 'registries' && effective[key] !== undefined) {
      fail('settings', `the effective pnpm configuration: ${key} is not allowed`);
    }
  }
  if (effective['registry'] !== NPM) fail('settings', `the registry must be ${NPM}`);

  const builds = settings['allowBuilds'] ?? {};
  if (!isDeepStrictEqual(effective['allowBuilds'] ?? {}, builds)) {
    fail('settings', 'the effective allowBuilds differs from the file');
  }
  const node = parseDocument(text).get('allowBuilds', true);
  if (isMap(node)) {
    for (const [index, pair] of node.items.entries()) {
      const key = pair.key;
      const reason =
        (isScalar(key) && key.commentBefore) ||
        (isScalar(pair.value) && pair.value.comment) ||
        // yaml gives the comment above the first entry to the map itself.
        (index === 0 && node.commentBefore);
      if (!reason) fail('settings', `allowBuilds ${String(key)} has no reason comment`);
    }
  } else if (node !== undefined) {
    fail('settings', 'allowBuilds must be a map');
  }

  for (const [name, specifier] of Object.entries((settings['overrides'] ?? {}) as Json)) {
    if (typeof specifier !== 'string' || !EXACT.test(specifier)) {
      fail('specifiers', `overrides ${name}: ${JSON.stringify(specifier)} is not an exact version`);
    }
  }
  for (const file of files()) {
    const name = file.split('/').pop() ?? '';
    if (name.startsWith('.pnpmfile.')) fail('settings', `${file} can rewrite any dependency`);
    if (name === '.npmrc') {
      const keys = readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => line.split('=')[0]?.trim() ?? '')
        .filter((key) => key !== '' && !/^[#;]/.test(key));
      // The same rule as for the environment; repeating the required values here is harmless.
      const env = Object.fromEntries(keys.map((key) => [`npm_config_${key}`, '']));
      for (const variable of guardedVariables(env)) {
        const key = variable.slice('npm_config_'.length);
        if (key === 'save-exact') continue;
        fail('settings', `${file}: ${key} belongs in ${WORKSPACE}`);
      }
    }
  }
}

interface Manifests {
  workspace: Set<string>;
  /** Directory -> names it depends on, for comparison with the installed list. */
  declared: Map<string, string[]>;
}

function checkSpecifiers(): Manifests {
  const manifests = files()
    .filter((file) => file === 'package.json' || file.endsWith('/package.json'))
    .map((file) => ({ file, content: JSON.parse(readFileSync(file, 'utf8')) as Json }));
  const workspace = new Set(manifests.map(({ content }) => String(content['name'])));
  const declared = new Map<string, string[]>();
  for (const { file, content } of manifests) {
    const names: string[] = [];
    for (const field of FIELDS) {
      for (const [name, specifier] of Object.entries((content[field] ?? {}) as Json)) {
        const where = `${file} ${field} ${name}: ${JSON.stringify(specifier)}`;
        if (workspace.has(name)) {
          if (specifier !== 'workspace:*') fail('specifiers', `${where} must be "workspace:*"`);
          continue;
        }
        if (typeof specifier !== 'string' || !EXACT.test(specifier)) {
          fail('specifiers', `${where} is not an exact version`);
        }
        if (field !== 'peerDependencies') names.push(name);
      }
    }
    for (const field of ['pnpm', 'resolutions', 'overrides']) {
      if (content[field] !== undefined) fail('specifiers', `${file}: "${field}" is not allowed`);
    }
    declared.set(file, names);
  }
  return { workspace, declared };
}

function checkLockfile({ workspace }: Manifests): Set<string> {
  const sync = pnpm(['install', '--frozen-lockfile', '--lockfile-only', '--ignore-scripts']);
  if (sync.status !== 0) {
    fail('lockfile', `not in sync with the manifests:\n${sync.stdout}${sync.stderr}`.trim());
  }
  const resolved = new Set<string>();
  // pnpm writes two documents: its own version first, then the workspace.
  for (const document of parseAllDocuments(readFileSync(LOCKFILE, 'utf8'))) {
    if (document.errors.length > 0) throw new Error(`${LOCKFILE} is not valid YAML`);
    const lock = document.toJS() as {
      importers?: Record<string, Record<string, unknown>>;
      packages?: Record<string, { resolution?: Json; version?: string }>;
    };
    for (const [key, entry] of Object.entries(lock.packages ?? {})) {
      const at = key.lastIndexOf('@');
      const version = key.slice(at + 1);
      if (at <= 0 || !EXACT.test(version)) {
        fail('lockfile', `${key} does not come from the npm registry`);
        continue;
      }
      resolved.add(key);
      const resolution = entry.resolution ?? {};
      const { integrity, tarball, ...rest } = resolution;
      if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
        fail('lockfile', `${key} has no sha512 integrity hash`);
      }
      const elsewhere =
        typeof tarball === 'string' ? !tarball.startsWith(NPM) : tarball !== undefined;
      if (elsewhere || Object.keys(rest).length > 0) {
        fail('lockfile', `${key} does not come from the npm registry`);
      }
    }
    for (const [dir, importer] of Object.entries(lock.importers ?? {})) {
      for (const [field, entries] of Object.entries(importer)) {
        if (!isObject(entries)) continue;
        for (const [name, value] of Object.entries(entries)) {
          const version = String((value as Json)['version']);
          const local = version.startsWith('link:') && workspace.has(name);
          if (!local && !/^\d/.test(version)) {
            fail('lockfile', `${dir} ${field} ${name} does not come from the npm registry`);
          }
        }
      }
    }
  }
  if (resolved.size === 0) fail('lockfile', 'no resolved package at all');
  return resolved;
}

interface Exception {
  name: string;
  version: string;
  license: string;
  reason: string;
  devOnly?: boolean;
}

interface Allowlist {
  licenses: string[];
  exceptions: Exception[];
}

/** name@version -> licence of what `pnpm licenses list` reports. */
function installed(args: string[]): Map<string, string> {
  const listed = json(['licenses', 'list', '--json', '--recursive', ...args]);
  if (!isObject(listed)) throw new Error('unexpected output of pnpm licenses');
  const found = new Map<string, string>();
  for (const [license, packages] of Object.entries(listed)) {
    if (!Array.isArray(packages)) throw new Error('unexpected output of pnpm licenses');
    for (const item of packages as { name: string; versions: string[] }[]) {
      for (const version of item.versions) found.set(`${item.name}@${version}`, license);
    }
  }
  return found;
}

/** A flat SPDX expression: one of the OR parts, or every AND part. Anything else is not allowed. */
function permitted(expression: string, allowed: string[]): boolean {
  const text = expression.replace(/^\((.*)\)$/, '$1');
  if (/[()]/.test(text) || (text.includes(' OR ') && text.includes(' AND '))) return false;
  if (text.includes(' AND ')) return text.split(' AND ').every((id) => allowed.includes(id));
  return text.split(' OR ').some((id) => allowed.includes(id));
}

function checkLicenses(manifests: Manifests, resolved: Set<string>): void {
  const { licenses, exceptions } = JSON.parse(readFileSync(LICENSES, 'utf8')) as Allowlist;
  const all = installed([]);
  const production = installed(['--prod']);
  // A list that misses what the manifests declare is not evidence about the licences.
  const names = new Set([...all.keys()].map((key) => key.slice(0, key.lastIndexOf('@'))));
  for (const [file, declared] of manifests.declared) {
    for (const name of declared.filter((name) => !names.has(name))) {
      fail('licences', `${name} of ${file} is not in the installed list; run pnpm install`);
    }
  }
  for (const [key, license] of all) {
    if (permitted(license, licenses)) continue;
    const exception = exceptions.find(
      (e) => `${e.name}@${e.version}` === key && e.license === license && e.reason,
    );
    if (!exception) fail('licences', `${key}: ${license || 'no licence'} is not allowed`);
  }
  for (const exception of exceptions) {
    const key = `${exception.name}@${exception.version}`;
    if (!resolved.has(key)) fail('licences', `stale exception: ${key} is not in the lockfile`);
    // Copyleft is accepted for development tooling only.
    if (exception.license.startsWith('MPL') && exception.devOnly !== true) {
      fail('licences', `${key}: an ${exception.license} exception must be devOnly`);
    }
    if (exception.devOnly === true && production.has(key)) {
      fail('licences', `${key} is marked devOnly but is a production dependency`);
    }
  }
}

function auditExceptions(): Map<string, string> {
  const found = new Map<string, string>();
  const today = new Date().toISOString().slice(0, 10);
  for (const line of readFileSync(EXCEPTIONS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const match = /^(GHSA(?:-[0-9a-z]{4}){3})[ \t]+(\d{4}-\d{2}-\d{2})[ \t]+\S.*$/.exec(line);
    const [, id = '', expires = ''] = match ?? [];
    if (!match || Number.isNaN(Date.parse(expires))) {
      fail('audit', `exception is not "<GHSA id> <YYYY-MM-DD> <reason>": ${line}`);
    } else if (expires < today) {
      fail('audit', `the exception for ${id} expired on ${expires}`);
    } else {
      found.set(id, expires);
    }
  }
  return found;
}

function audit(): void {
  const excepted = auditExceptions();
  // Exit code 1 means "found something"; a registry error also exits 1, without a report.
  const { status, stdout, stderr } = pnpm(['audit', '--json']);
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    report = undefined;
  }
  const advisories = isObject(report) ? report['advisories'] : undefined;
  const metadata = isObject(report) ? report['metadata'] : undefined;
  const counts = isObject(metadata) ? metadata['vulnerabilities'] : undefined;
  if ((status !== 0 && status !== 1) || !isObject(advisories) || !isObject(counts)) {
    fail('audit', `no audit report from the registry:\n${stdout}${stderr}`.trim().slice(0, 2000));
    return;
  }
  const serious = ['high', 'critical'];
  let listed = 0;
  for (const advisory of Object.values(advisories) as Json[]) {
    const severity = String(advisory['severity']);
    if (['info', 'low', 'moderate'].includes(severity)) continue;
    listed += 1;
    const id = String(advisory['github_advisory_id']);
    if (!excepted.has(id)) {
      fail('audit', `${severity} ${id} in ${String(advisory['module_name'])}`);
    }
  }
  const counted = serious.reduce((sum, level) => sum + Number(counts[level]), 0);
  if (!(counted === 0 || listed > 0)) {
    fail('audit', 'the report counts high or critical advisories but lists none');
  }
}

/** Why the audit has to run; undefined when nothing it looks at changed. */
function auditReason(range: Range, forced: boolean): string | undefined {
  if (forced) return 'requested';
  if (range.kind === 'history') return 'no base to compare with';
  const relevant =
    /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.[cm]?js)$|^scripts\/ci\/audit-exceptions\.txt$/;
  const diff = ['diff', '--name-only', '--no-renames', '-z'];
  const changed = [
    ...gitList([...diff, `${range.base}...${range.head}`]),
    // Local runs: what is not committed yet counts too.
    ...gitList([...diff, 'HEAD']),
    ...gitList(['ls-files', '-z', '--others', '--exclude-standard']),
  ].find((file) => relevant.test(file));
  return changed === undefined ? undefined : `${changed} changed`;
}

/** Which commits change dependencies: they should be `chore(deps)` commits of their own. */
function reportDependencyCommits(range: Range): void {
  if (range.kind !== 'range') return;
  const blocks = (ref: string, file: string): string => {
    if (gitList(['ls-tree', '-z', ref, '--', file]).length === 0) return '{}';
    const content = JSON.parse(git(['show', `${ref}:${file}`]).toString()) as Json;
    return JSON.stringify(FIELDS.map((field) => content[field] ?? {}));
  };
  const lines: string[] = [];
  for (const commit of commitsOf(range)) {
    const changed = gitList(['diff-tree', '-r', '-z', '--no-commit-id', '--name-only', commit]);
    const touched = changed.filter((file) => {
      if (file === LOCKFILE) return true;
      if (file !== 'package.json' && !file.endsWith('/package.json')) return false;
      return blocks(`${commit}^`, file) !== blocks(commit, file);
    });
    if (touched.length === 0) continue;
    const subject = git(['log', '-1', '--format=%s', commit]).toString().trim();
    const note = subject.startsWith('chore(deps)') ? '' : '  <- not a chore(deps) commit';
    lines.push(`  ${commit.slice(0, 10)} ${JSON.stringify(subject)}${note}`);
  }
  console.log(
    lines.length === 0
      ? 'dependency-policy: no commit changes dependencies'
      : `dependency-policy: commits that change dependencies (report only):\n${lines.join('\n')}`,
  );
}

function main(): void {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' }, audit: { type: 'boolean' } },
  });
  const range = resolveRange(values.base, values.head);
  const weakening = guardedVariables(process.env);
  if (weakening.length > 0) {
    fail('environment', `these variables override the settings: ${weakening.join(', ')}`);
  }
  checkSettings();
  const manifests = checkSpecifiers();
  checkLicenses(manifests, checkLockfile(manifests));
  const reason = auditReason(range, values.audit === true);
  if (reason === undefined) {
    console.log(
      `dependency-policy: audit NOT RUN (no manifest or lockfile change in ${describeRange(range)})`,
    );
  } else {
    console.log(`dependency-policy: audit runs (${reason})`);
    audit();
  }
  reportDependencyCommits(range);

  if (problems.length === 0) {
    console.log('dependency-policy: PASSED');
    return;
  }
  console.error(['dependency-policy: FAILED', ...problems.map((p) => `  - ${p}`)].join('\n'));
  process.exitCode = 1;
}

if (!existsSync(join(process.cwd(), WORKSPACE))) {
  console.error('dependency-policy: run it at the repository root');
  process.exitCode = 2;
} else {
  try {
    main();
  } catch (error) {
    console.error(`dependency-policy: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
