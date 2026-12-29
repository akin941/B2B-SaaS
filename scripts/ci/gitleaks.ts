/**
 * The pinned gitleaks release. The release archive is verified by SHA-256 every time before the
 * binary in it is used; a missing or different archive is an error.
 * Usage: node gitleaks.ts install   (downloads once; no network when the archive is already there)
 * GITLEAKS_ARCHIVE names another location of the archive; it is verified the same way.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const VERSION = '8.30.1';

// From gitleaks_8.30.1_checksums.txt of the release.
const ARCHIVES: Record<string, [platform: string, sha256: string]> = {
  'linux-x64': ['linux_x64', '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb'],
  'linux-arm64': [
    'linux_arm64',
    'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080',
  ],
  'darwin-x64': ['darwin_x64', 'dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709'],
  'darwin-arm64': [
    'darwin_arm64',
    'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
  ],
};

function pinned(): { name: string; sha256: string } {
  const entry = ARCHIVES[`${process.platform}-${process.arch}`];
  if (!entry) throw new Error(`no pinned gitleaks for ${process.platform}-${process.arch}`);
  return { name: `gitleaks_${VERSION}_${entry[0]}.tar.gz`, sha256: entry[1] };
}

function archivePath(): string {
  return (
    process.env['GITLEAKS_ARCHIVE'] ??
    join(resolve(import.meta.dirname, '../..'), 'node_modules/.cache/gitleaks', pinned().name)
  );
}

function verify(path: string): void {
  if (!existsSync(path)) {
    throw new Error(`gitleaks is missing (${path}); run: pnpm run gitleaks:install`);
  }
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (actual !== pinned().sha256) {
    throw new Error(`checksum mismatch for ${path}: expected ${pinned().sha256}, got ${actual}`);
  }
}

/** Extracts the binary of the verified archive into `dir` and returns its path. */
export function extractGitleaks(dir: string): string {
  const archive = archivePath();
  verify(archive);
  const tar = spawnSync('tar', ['-xzf', archive, '-C', dir, 'gitleaks'], { encoding: 'utf8' });
  if (tar.status !== 0) throw new Error(`cannot extract gitleaks: ${tar.stderr.trim()}`);
  return join(dir, 'gitleaks');
}

export function install(): void {
  const path = archivePath();
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    // Its own name per process, then an atomic rename: two runs may install at once.
    const part = `${path}.${String(process.pid)}.part`;
    const url = `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${pinned().name}`;
    // curl, not fetch: it honours the proxy variables.
    const curl = spawnSync(
      'curl',
      ['--fail', '--silent', '--show-error', '--location', '--retry', '3', '-o', part, url],
      { stdio: 'inherit' },
    );
    if (curl.status !== 0) throw new Error(`cannot download ${url}`);
    verify(part);
    renameSync(part, path);
  }
  verify(path);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    if (process.argv[2] !== 'install') throw new Error('usage: gitleaks.ts install');
    install();
    console.log(`gitleaks ${VERSION}: verified`);
  } catch (error) {
    console.error(`gitleaks: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
