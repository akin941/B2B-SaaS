/**
 * Installs the Claude Agent SDK for the runtime trial (poc/runtime-a) into a directory outside the
 * repository. The SDK is not open source and is no dependency of ours (ADR-0027): nothing of it
 * may lie in the repository, and no manifest or lockfile names it. Pinned here instead: version,
 * integrity and publication date of every package. Each archive is checked before it is unpacked.
 * No package manager runs, so no install script can.
 *
 * Usage: node scripts/eval/install-agent-sdk.ts <directory>   (linux-x64; new or empty)
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Pinned {
  readonly name: string;
  readonly version: string;
  /** As the registry publishes it: SHA-512 of the archive. */
  readonly integrity: string;
  readonly licence: string;
  readonly published: string;
  readonly unpackedBytes: number;
}

const PROPRIETARY = 'proprietary (all rights reserved)';

/**
 * The SDK, its native program for this platform, and its peers. The entry of the SDK that the trial
 * loads has its peers built in: they are installed because it declares them, and nothing loads them.
 */
export const PACKAGES: readonly Pinned[] = [
  {
    name: '@anthropic-ai/claude-agent-sdk',
    version: '0.3.358',
    integrity:
      'sha512-rvQrBEsWvsh0fBhu0v9gUTtub2UPiw6cJxkrclM8MZrSc9Xzh+7yd9aI1+330vPDDdxZpk65GYoGyCnWIMnKJQ==',
    licence: PROPRIETARY,
    published: '2026-12-24T03:48:44.120Z',
    unpackedBytes: 5_737_753,
  },
  {
    name: '@anthropic-ai/claude-agent-sdk-linux-x64',
    version: '0.3.358',
    integrity:
      'sha512-bZfCx2UTYBeCTNt/gPRSK+GnlHvqzbtgl0JYMsrWOh5cV71doO4Gg/cC4Qzf3cv+Jzj7Hjg5H4IG/3juMfnGXA==',
    licence: PROPRIETARY,
    published: '2026-12-24T03:49:21.414Z',
    unpackedBytes: 326_460_669,
  },
  {
    name: '@anthropic-ai/sdk',
    version: '1.25.0',
    integrity:
      'sha512-+PBRxK7amKUKyBpP32pyTOZlStogmvBf36RBeBK5osjWmpCupq9Z6FrdN+UiIR6+KdwbCR6196UWH9YOJAiuQQ==',
    licence: 'Apache-2.0',
    published: '2026-12-22T18:40:05.220Z',
    unpackedBytes: 23_142_605,
  },
  {
    name: '@modelcontextprotocol/sdk',
    version: '1.32.3',
    integrity:
      'sha512-S6tReHTa9RR8WYYnofFPnLG4nqKWAQV6Oso4565HRMaPf0UwwMnfjM1SM+7wwVWhnleXTxuf0C1C6CAqUjE90w==',
    licence: 'MIT',
    published: '2026-12-17T18:51:28.171Z',
    unpackedBytes: 4_514_158,
  },
  {
    name: 'zod',
    version: '4.6.7',
    integrity:
      'sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==',
    licence: 'MIT',
    published: '2026-10-12T16:29:37.778Z',
    unpackedBytes: 6_148_944,
  },
];

/** As for the dependencies of the repository (`minimumReleaseAge`). */
const MINIMUM_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const REPOSITORY = resolve(import.meta.dirname, '../..');

export type Fetch = (url: string) => Promise<Buffer>;

const download: Fetch = async (url) => {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`${url}: ${String(response.status)}`);
  return Buffer.from(await response.arrayBuffer());
};

const archiveUrl = ({ name, version }: Pinned): string =>
  `https://registry.npmjs.org/${name}/-/${name.replace(/^.*\//, '')}-${version}.tgz`;

/** The path with its links followed, also of a directory that is not there yet. */
function real(path: string): string {
  return existsSync(path)
    ? realpathSync(path)
    : join(real(dirname(path)), relative(dirname(path), path));
}

/** Any checkout of any repository counts, not this one alone. */
function insideRepository(directory: string): boolean {
  if (directory === REPOSITORY || existsSync(join(directory, '.git'))) return true;
  const parent = dirname(directory);
  return parent !== directory && insideRepository(parent);
}

export async function install(
  target: string,
  packages: readonly Pinned[] = PACKAGES,
  { fetchArchive = download, now = Date.now() } = {},
): Promise<void> {
  const directory = real(resolve(target));
  if (insideRepository(directory)) throw new Error('the SDK may not be installed in a repository');
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error(`not empty: ${directory}`);
  }
  for (const { name, version, published } of packages) {
    if (!(now - Date.parse(published) >= MINIMUM_AGE_MS)) {
      throw new Error(`${name}@${version} was published less than 3 days ago`);
    }
  }
  mkdirSync(directory, { recursive: true });
  for (const one of packages) {
    const archive = await fetchArchive(archiveUrl(one));
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    if (integrity !== one.integrity) {
      throw new Error(`integrity mismatch for ${one.name}@${one.version}: got ${integrity}`);
    }
    const place = join(directory, 'node_modules', one.name);
    mkdirSync(place, { recursive: true });
    const tar = spawnSync(
      'tar',
      ['-xzf', '-', '-C', place, '--strip-components=1', '--no-same-owner'],
      {
        input: archive,
        encoding: 'utf8',
      },
    );
    if (tar.status !== 0) throw new Error(`cannot unpack ${one.name}: ${tar.stderr.trim()}`);
    const manifest = JSON.parse(readFileSync(join(place, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
    };
    if (manifest.name !== one.name || manifest.version !== one.version) {
      throw new Error(`the archive of ${one.name}@${one.version} holds something else`);
    }
  }
  writeFileSync(join(directory, 'installed.json'), `${JSON.stringify(packages, null, 2)}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory] = process.argv.slice(2);
  if (directory === undefined) throw new Error('usage: install-agent-sdk.ts <directory>');
  if (`${process.platform}-${process.arch}` !== 'linux-x64') {
    throw new Error('only the linux-x64 program is pinned');
  }
  await install(directory);
  for (const { name, version, licence, published, unpackedBytes } of PACKAGES) {
    const size = `${(unpackedBytes / 1_000_000).toFixed(1)} MB`;
    console.info([name, version, licence, published.slice(0, 10), size].join(' | '));
  }
}
