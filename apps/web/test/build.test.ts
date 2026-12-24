/** One build, served under two configurations, and what must not be in it. */
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, preview } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';

const app = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'web-build-'));
const built = join(scratch, 'built');
const CANARY = 'canary-from-the-build-machine';

beforeAll(async () => {
  // Vitest runs with NODE_ENV=test, under which Vite would build the development bundle.
  vi.stubEnv('NODE_ENV', 'production');
  // As on a build machine that has such variables: none of them may end up in the output.
  vi.stubEnv('VITE_CANARY', CANARY);
  vi.stubEnv('VITE_API_URL', CANARY);
  await build({ root: app, logLevel: 'error', build: { outDir: built } });
}, 120_000);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

const files = (directory: string) =>
  globSync('**/*', { cwd: directory, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();

/** Serves a copy of the build with this configuration and returns what a browser would get. */
async function serve(name: string, config: object) {
  const directory = join(scratch, name);
  cpSync(built, directory, { recursive: true });
  writeFileSync(join(directory, 'config.json'), JSON.stringify(config));
  const server = await preview({
    root: app,
    logLevel: 'error',
    build: { outDir: directory },
    preview: { port: 0, strictPort: false },
  });
  try {
    const [origin = ''] = server.resolvedUrls?.local ?? [];
    const at = (path: string) => new URL(path, origin);
    const html = await (await fetch(at('/'))).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, path]) => path);
    const hashes = await Promise.all(
      assets.map(async (path = '') => {
        const body = await (await fetch(at(path))).arrayBuffer();
        return `${path} ${createHash('sha256').update(Buffer.from(body)).digest('hex')}`;
      }),
    );
    const read = await loadConfig((path) => fetch(at(path as string)));
    return { html, hashes, read };
  } finally {
    await server.close();
  }
}

describe('the production build', { timeout: 60_000 }, () => {
  it('is one bundle that takes its configuration from the server it is on', async () => {
    const first = { apiBaseUrl: '/api/v1', defaultLocale: 'tr' };
    const second = { apiBaseUrl: '/behind-a-proxy/api/v1', defaultLocale: 'en' };
    const one = await serve('one', first);
    const two = await serve('two', second);
    expect(one.hashes.length).toBeGreaterThanOrEqual(2);
    expect(two.hashes).toEqual(one.hashes);
    expect(two.html).toBe(one.html);
    expect(one.read).toEqual({ ok: true, config: first });
    expect(two.read).toEqual({ ok: true, config: second });
    console.log(
      `one build, two configurations:\n  ${JSON.stringify(one.read)}\n  ${JSON.stringify(two.read)}\n  ` +
        one.hashes.map((hash) => hash.slice(0, hash.indexOf(' ') + 13)).join('\n  '),
    );
  });

  it('is the production bundle', () => {
    const scripts = files(built).filter((file) => file.endsWith('.js'));
    for (const name of scripts) {
      // What only the development build of React says.
      expect(readFileSync(join(built, name), 'utf8')).not.toContain('react-stack-top-frame');
    }
  });

  it('holds nothing of the environment it was built in', () => {
    for (const name of files(built)) {
      expect(readFileSync(join(built, name), 'utf8'), name).not.toContain(CANARY);
    }
    // Vite fills `%NAME%` in the page with the variable of that name, whatever the name.
    expect(readFileSync(join(app, 'index.html'), 'utf8')).not.toMatch(/%[A-Z0-9_]+%/);
  });

  it('has no source map and no inline script or style', () => {
    const names = files(built);
    expect(names.filter((name) => name.endsWith('.map'))).toEqual([]);
    for (const name of names.filter((file) => /\.(js|css)$/.test(file))) {
      expect(readFileSync(join(built, name), 'utf8')).not.toContain('sourceMappingURL');
    }
    const html = readFileSync(join(built, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attributes, content] of scripts) {
      expect(attributes).toContain('src="/');
      expect(content).toBe('');
    }
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/);
  });
});
