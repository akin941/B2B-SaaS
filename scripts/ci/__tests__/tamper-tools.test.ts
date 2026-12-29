/**
 * Runs the step of ci.yml that gets TypeScript for the promotion guard, with an `npm` on PATH that
 * hands out a prepared archive: no network in these tests.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { NEUTRAL, repository } from './fixture.ts';
import { root, run } from './helpers.ts';

const workflow = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, { steps: { run?: string }[] }>;
};
const STEP =
  workflow.jobs['promotion-guard']?.steps.find((step) => step.run?.includes('npm pack'))?.run ?? '';

const scratch = mkdtempSync(join(tmpdir(), 'tools-'));
const made: (() => void)[] = [];
afterAll(() => {
  for (const remove of made) remove();
  rmSync(scratch, { recursive: true, force: true });
});

const VERSION = '6.0.3';
const archive = join(scratch, `typescript-${VERSION}.tgz`);
mkdirSync(join(scratch, 'package'));
writeFileSync(join(scratch, 'package/package.json'), '{"name":"typescript"}');
run('tar', ['-czf', archive, '-C', scratch, 'package']);
const HASH = `sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`;
mkdirSync(join(scratch, 'bin'));
writeFileSync(
  join(scratch, 'bin/npm'),
  `#!/usr/bin/env bash\ncp '${archive}' . && echo 'typescript-${VERSION}.tgz'\n`,
);
chmodSync(join(scratch, 'bin/npm'), 0o755);

const manifest = (typescript: string): string =>
  JSON.stringify({ devDependencies: { typescript } });
const lock = (version: string, hash: string): string =>
  [
    'packages:',
    `  typescript@${version}:`,
    `    resolution: {integrity: ${hash}}`,
    'snapshots:',
    `  typescript@${version}: {}`,
    '',
  ].join('\n');
const GOOD = { 'package.json': manifest(VERSION), 'pnpm-lock.yaml': lock(VERSION, HASH) };

function step(base: Record<string, string>, head: Record<string, string> = {}) {
  const r = repository();
  made.push(r.remove);
  const from = r.commit(base);
  const to = r.commit(head);
  const temp = mkdtempSync(join(scratch, 'run-'));
  const result = run('bash', ['-eo', 'pipefail', '-c', STEP], {
    cwd: temp,
    env: {
      ...NEUTRAL,
      BASE_SHA: from,
      HEAD_SHA: to,
      GITHUB_WORKSPACE: r.dir,
      PATH: `${join(scratch, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`,
    },
  });
  const tools = join(temp, 'tamper-tools');
  return {
    status: result.status,
    installed: existsSync(join(tools, 'node_modules/typescript/package.json')),
    fromHead: existsSync(join(tools, 'typescript-from-head')),
  };
}

describe('the TypeScript step of the promotion guard', () => {
  it('unpacks the archive the base lockfile has the hash of', () => {
    expect(step(GOOD)).toEqual({ status: 0, installed: true, fromHead: false });
  });

  it('reads a large lockfile to its end', () => {
    // Far more than a pipe holds after the entry: a reader that left early would break the writer.
    const rest = Array.from({ length: 20_000 }, (_, i) => `  filler${String(i)}@1.0.0: {}`);
    const large = `${lock(VERSION, HASH)}${rest.join('\n')}\n`;
    const files = { ...GOOD, 'pnpm-lock.yaml': large };
    for (let run = 0; run < 3; run += 1) {
      expect(step(files)).toEqual({ status: 0, installed: true, fromHead: false });
    }
  });

  it('takes nothing from the head while the base names a version', () => {
    const other = lock(VERSION, `sha512-${'A'.repeat(86)}==`);
    expect(step(GOOD, { 'pnpm-lock.yaml': other })).toMatchObject({ status: 0, fromHead: false });
  });

  it.each([
    ['another hash in the lockfile', lock(VERSION, `sha512-${'A'.repeat(86)}==`)],
    ['no entry for the version', lock('6.0.2', HASH)],
    ['no hash in the entry', `packages:\n  typescript@${VERSION}:\n    engines: {}\n`],
  ])('fails closed on %s', (_, lockfile) => {
    const result = step({ ...GOOD, 'pnpm-lock.yaml': lockfile });
    expect(result.status).not.toBe(0);
    expect(result.installed).toBe(false);
  });

  it.each<[string, Record<string, string>]>([
    ['no package.json', { 'a.txt': 'x\n' }],
    ['a range', { 'package.json': manifest('^6.0.0') }],
    ['no TypeScript', { 'package.json': '{}' }],
  ])('takes the version of the head, and says so, when the base has %s', (_, base) => {
    expect(step(base, GOOD)).toEqual({ status: 0, installed: true, fromHead: true });
  });

  it('fails when the head names no exact version either', () => {
    expect(step({ 'a.txt': 'x\n' }, { 'package.json': manifest('latest') }).status).not.toBe(0);
  });
});
