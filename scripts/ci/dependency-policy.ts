/**
 * The dependency policy of docs/process/CI_GATES.md: environment, pnpm settings, specifiers,
 * lockfile, licences and, when a manifest or the lockfile changed, known vulnerabilities.
 * Usage: dependency-policy.ts [--base <ref> --head <ref>] [--audit]
 * Run at the repository root. Exit: 0 clean, 1 violations, 2 the check could not be done.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { isMap, isScalar, parse, parseAllDocuments, parseDocument } from 'yaml';
import { commitsOf, describeRange, git, gitList, type Range, resolveRange } from './git-range.ts';
import { productionClosure, workspaceLock } from './lockfile.ts';
import { DANGEROUS_KEYS, guardedVariables, WORKSPACE_KEYS } from './pnpm-env.ts';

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

/**
 * The only edges an override may remove (`parent>child: '-'`), each with its reason. pnpm links an
 * optional peer that a package names as soon as the workspace has it somewhere, and what is linked
 * counts as shipped. Nothing but an optional peer may be here: the registry is asked. It makes the
 * list of what ships true and is no barrier at run time: the package still finds both through the
 * node_modules/.pnpm/node_modules that all packages share.
 */
const REMOVED_PEERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'better-auth': {
    vitest: 'Only its test utilities import it, which auth-library-entries forbids',
    pg: 'It gets its database from our adapter: the driver ships with packages/db, not with it',
    react: 'Only its browser client imports it, which nothing here does: React ships with apps/web',
    'react-dom': 'As react: the server must not count as shipping it',
  },
};

const problems: string[] = [];
const fail = (section: string, text: string): void => {
  problems.push(`${section}: ${text}`);
};

/** The log of a public repository must not carry the credential of a URL, wherever it came from. */
// A password may itself hold "@": what follows, up to the last one before a "/" or a space, is
// masked with it.
const mask = (text: string): string =>
  text.replace(/:\/\/(?:[^\s"'/@]*:[^\s"'@]*|[^\s"'/@]+)@(?:[^\s"'/]*@)?/g, '://****@');
const say = (text: string): void => {
  console.log(mask(text));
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

/** Every entry of this map in the workspace file needs a comment that says why. */
function requireReasons(text: string, name: string): void {
  const node = parseDocument(text).get(name, true);
  if (node === undefined) return;
  if (!isMap(node)) {
    fail('settings', `${name} must be a map`);
    return;
  }
  for (const [index, pair] of node.items.entries()) {
    const key = pair.key;
    const reason =
      (isScalar(key) && key.commentBefore) ||
      (isScalar(pair.value) && pair.value.comment) ||
      // yaml gives the comment above the first entry to the map itself.
      (index === 0 && node.commentBefore);
    if (!reason) fail('settings', `${name} ${String(key)} has no reason comment`);
  }
}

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
  for (const key of Object.keys(settings)) {
    if (!WORKSPACE_KEYS.includes(key)) fail('settings', `${WORKSPACE}: ${key} is not allowed`);
  }
  for (const key of DANGEROUS_KEYS) {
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
  requireReasons(text, 'allowBuilds');
  requireReasons(text, 'patchedDependencies');
  for (const [key, patch] of Object.entries((settings['patchedDependencies'] ?? {}) as Json)) {
    const inside =
      typeof patch === 'string' &&
      patch === posix.normalize(patch) &&
      patch.startsWith('patches/') &&
      existsSync(patch);
    if (!inside) fail('settings', `patchedDependencies ${key} must name a file under patches/`);
  }

  checkOverrides((settings['overrides'] ?? {}) as Json);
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

/** The names in `a@1>b`, the pattern of an override. */
const packagesIn = (pattern: string): string[] =>
  pattern.split('>').map((part) => part.replace(/(?!^)@.*$/, ''));

/** An exact version, or one of the removals above; and every removal above is there. */
function checkOverrides(overrides: Json): void {
  const removals = Object.entries(REMOVED_PEERS).flatMap(([parent, children]) =>
    Object.keys(children).map((child) => `${parent}>${child}`),
  );
  for (const [name, specifier] of Object.entries(overrides)) {
    // pnpm trims a name before it applies it, so it would not be the one that is judged below.
    if (/\s/.test(name)) {
      fail('specifiers', `overrides ${JSON.stringify(name)}: white space in the name`);
      continue;
    }
    if (specifier === '-') {
      if (!removals.includes(name)) fail('specifiers', `overrides ${name}: may not be removed`);
    } else if (typeof specifier !== 'string' || !EXACT.test(specifier)) {
      fail('specifiers', `overrides ${name}: the specifier is not an exact version`);
    } else if (packagesIn(name).some((each) => Object.hasOwn(REMOVED_PEERS, each))) {
      // It would change what the removals beside it were reviewed for.
      fail('specifiers', `overrides ${name}: only the listed removals may name this package`);
    }
  }
  for (const name of removals.filter((name) => overrides[name] !== '-')) {
    fail('specifiers', `stale removal: ${name} is listed in the gate and not in ${WORKSPACE}`);
  }
}

/**
 * Whether every removed edge is an optional peer of the locked version, by the registry: pnpm
 * leaves a removed peer out of the lockfile too. Runs with the audit, so whenever the workspace
 * file or the lockfile changed.
 */
function checkRemovedPeers(resolved: Set<string>): void {
  for (const [parent, children] of Object.entries(REMOVED_PEERS)) {
    const locked = [...resolved].filter((key) => key.slice(0, key.lastIndexOf('@')) === parent);
    if (locked.length === 0) fail('specifiers', `stale removal: ${parent} is not in the lockfile`);
    for (const key of locked) {
      const fields = ['dependencies', 'optionalDependencies', 'peerDependencies'];
      const args = ['view', key, 'name', ...fields, 'peerDependenciesMeta', '--json'];
      const { status, stdout } = pnpm(args);
      let answer: unknown;
      try {
        answer = JSON.parse(stdout);
      } catch {
        answer = undefined;
      }
      if (status !== 0 || !isObject(answer) || answer['name'] !== parent) {
        fail('specifiers', `${key}: the registry does not say what it depends on`);
        continue;
      }
      const field = (name: string): Json => {
        const value = answer[name];
        return isObject(value) ? value : {};
      };
      for (const child of Object.keys(children)) {
        const meta = field('peerDependenciesMeta')[child];
        const optional =
          child in field('peerDependencies') &&
          isObject(meta) &&
          meta['optional'] === true &&
          !(child in field('dependencies')) &&
          !(child in field('optionalDependencies'));
        if (!optional) fail('specifiers', `${child} is not an optional peer of ${key}`);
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
        // The specifier itself is not echoed: it can be a URL with a credential.
        const where = `${file} ${field} ${name}: the specifier`;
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

/** An entry names one package, or the platform builds of a family ("x" and "x-<os>-<cpu>"). */
interface Exception {
  name?: string;
  family?: string;
  version: string;
  license: string;
  reason: string;
  devOnly?: boolean;
}

interface Allowlist {
  licenses: string[];
  exceptions: Exception[];
}

const PLATFORM = /^-(?:android|darwin|freebsd|linux|netbsd|openharmony|sunos|wasm32|win32)-/;

function names(exception: Exception, key: string): boolean {
  const at = key.lastIndexOf('@');
  const name = key.slice(0, at);
  if (exception.version !== key.slice(at + 1)) return false;
  const { family } = exception;
  if (family === undefined) return exception.name === name;
  return name === family || (name.startsWith(family) && PLATFORM.test(name.slice(family.length)));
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

/** What pnpm says when the registry answered that it has no such package or version. */
const NOT_FOUND = ['ERR_PNPM_PACKAGE_NOT_FOUND', 'ERR_PNPM_FETCH_404'];

/**
 * The licence the registry states for this exact version; undefined if it states none or has no
 * such version, null if the registry did not answer.
 */
function registryLicense(key: string): string | null | undefined {
  const { status, stdout } = pnpm(['view', key, 'license', '--json']);
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    value = undefined;
  }
  if (status !== 0) {
    const error = isObject(value) ? value['error'] : undefined;
    const code = isObject(error) ? String(error['code']) : '';
    return NOT_FOUND.includes(code) ? undefined : null;
  }
  return typeof value === 'string' ? value : undefined;
}

/** Returns the check that needs the registry: it runs when the audit does. */
function checkLicenses(manifests: Manifests, resolved: Set<string>): () => void {
  const { licenses, exceptions } = JSON.parse(readFileSync(LICENSES, 'utf8')) as Allowlist;
  const all = installed([]);
  const production = installed(['--prod']);
  // A list that misses what the manifests declare is not evidence about the licences.
  const listed = new Set([...all.keys()].map((key) => key.slice(0, key.lastIndexOf('@'))));
  for (const [file, declared] of manifests.declared) {
    for (const name of declared.filter((name) => !listed.has(name))) {
      fail('licences', `${name} of ${file} is not in the installed list; run pnpm install`);
    }
  }
  for (const [key, license] of all) {
    if (permitted(license, licenses)) continue;
    const exception = exceptions.find((e) => names(e, key) && e.license === license && e.reason);
    if (!exception) fail('licences', `${key}: ${license || 'no licence'} is not allowed`);
  }

  // Builds for other platforms are locked, may ship elsewhere and cannot be read here.
  const elsewhere: [key: string, entry: Exception][] = [];
  for (const key of [...resolved].filter((key) => !all.has(key)).sort()) {
    const entry = exceptions.find((e) => names(e, key) && e.reason && e.license);
    if (entry) elsewhere.push([key, entry]);
    else fail('licences', `${key}: not installed here and no entry names it`);
  }
  if (elsewhere.length > 0) {
    say(
      [
        `dependency-policy: ${String(elsewhere.length)} locked packages are not installed here; licence as entered:`,
        ...elsewhere.map(([key, entry]) => `  ${key} ${entry.license}`),
      ].join('\n'),
    );
  }

  const shipped = productionClosure(Object.keys(workspaceLock().importers ?? {}));
  for (const exception of exceptions) {
    const label = `${exception.family ?? exception.name ?? ''}@${exception.version}`;
    const covered = [...resolved].filter((key) => names(exception, key));
    if (covered.length === 0) {
      fail('licences', `stale exception: ${label} is not in the lockfile`);
    }
    // Copyleft is accepted for development tooling only.
    if (exception.license.startsWith('MPL') && exception.devOnly !== true) {
      fail('licences', `${label}: an ${exception.license} exception must be devOnly`);
    }
    if (exception.devOnly !== true) continue;
    for (const key of covered.filter((key) => production.has(key) || shipped.has(key))) {
      fail('licences', `${key} is marked devOnly but is a production dependency`);
    }
  }

  return () => {
    for (const [index, [key, entry]] of elsewhere.entries()) {
      const actual = registryLicense(key);
      // Every further lookup would wait for the same failure until the job times out.
      if (actual === null) {
        const left = elsewhere.length - index - 1;
        fail(
          'licences',
          `${key}: no licence from the registry; ${String(left)} further lookups not tried`,
        );
        break;
      }
      if (actual === undefined) fail('licences', `${key}: no licence from the registry`);
      else if (actual !== entry.license) {
        fail('licences', `${key}: the registry says ${actual}, the entry ${entry.license}`);
      }
    }
  };
}

/** An accepted advisory is looked at again within this time. */
const LONGEST_EXCEPTION_DAYS = 90;

function auditExceptions(): Map<string, string> {
  const found = new Map<string, string>();
  const day = (offset: number): string =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const today = day(0);
  const latest = day(LONGEST_EXCEPTION_DAYS);
  for (const line of readFileSync(EXCEPTIONS, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const match = /^(GHSA(?:-[0-9a-z]{4}){3})[ \t]+(\d{4}-\d{2}-\d{2})[ \t]+\S.*$/.exec(line);
    const [, id = '', expires = ''] = match ?? [];
    if (!match || Number.isNaN(Date.parse(expires))) {
      fail('audit', `exception is not "<GHSA id> <YYYY-MM-DD> <reason>": ${line}`);
    } else if (expires < today) {
      fail('audit', `the exception for ${id} expired on ${expires}`);
    } else if (expires > latest) {
      fail('audit', `the exception for ${id} lasts more than 90 days (${expires})`);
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
  const reported = new Set(
    (Object.values(advisories) as Json[]).map((a) => String(a['github_advisory_id'])),
  );
  for (const id of excepted.keys()) {
    if (!reported.has(id)) fail('audit', `stale exception: ${id} is not reported any more`);
  }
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
    /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.[cm]?js)$|^scripts\/ci\/(audit-exceptions\.txt|license-allowlist\.json)$/;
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
  if (range.kind !== 'range') {
    say('dependency-policy: dependency commits not reported (the whole history has no base)');
    return;
  }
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
  say(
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
  const resolved = checkLockfile(manifests);
  const verifyElsewhere = checkLicenses(manifests, resolved);
  const reason = auditReason(range, values.audit === true);
  if (reason === undefined) {
    say(
      `dependency-policy: audit NOT RUN (no manifest or lockfile change in ${describeRange(range)})`,
    );
  } else {
    say(`dependency-policy: audit runs (${reason})`);
    verifyElsewhere();
    checkRemovedPeers(resolved);
    audit();
  }
  reportDependencyCommits(range);

  if (problems.length === 0) {
    console.log('dependency-policy: PASSED');
    return;
  }
  console.error(mask(['dependency-policy: FAILED', ...problems.map((p) => `  - ${p}`)].join('\n')));
  process.exitCode = 1;
}

if (!existsSync(join(process.cwd(), WORKSPACE))) {
  console.error('dependency-policy: run it at the repository root');
  process.exitCode = 2;
} else {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(mask(`dependency-policy: ${message}`));
    process.exitCode = 2;
  }
}
