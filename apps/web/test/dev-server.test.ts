/**
 * The development server, as vite.config.ts makes it: it serves the app and nothing else of the
 * machine, and lets no page of another origin read what it serves.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const app = resolve(import.meta.dirname, '..');
const repository = resolve(app, '../..');
/** Where the local database passwords are: a harmless file of this test stands in for one. */
const secrets = join(repository, 'infra/compose/.secrets');
const planted = join(secrets, `planted-by-the-dev-server-test-${String(process.pid)}`);
const TEXT = 'planted text, not a secret';
/** Another development server of the same machine. */
const NEIGHBOUR = 'http://localhost:9999';

let server: ViteDevServer;
let origin = '';

beforeAll(async () => {
  mkdirSync(secrets, { recursive: true, mode: 0o700 });
  writeFileSync(planted, TEXT);
  server = await createServer({
    root: app,
    logLevel: 'silent',
    server: { port: 0, strictPort: false },
  });
  await server.listen();
  origin = (server.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
}, 120_000);

afterAll(async () => {
  await server.close();
  if (existsSync(planted)) rmSync(planted);
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${origin}${path}`, { headers });

describe('the development server', { timeout: 60_000 }, () => {
  it.each(['', '?raw', '?import&raw', '?url', '?inline'])(
    'refuses a file of the secrets folder, asked for with "%s"',
    async (query) => {
      const answer = await get(`/@fs${planted}${query}`, { origin: NEIGHBOUR });
      expect(answer.status).toBe(403);
      expect(await answer.text()).not.toContain(TEXT);
      expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    },
  );

  it.each(['/', '/src/main.tsx', '/config.json'])(
    'sends no CORS header to another local origin for %s',
    async (path) => {
      const answer = await get(path, { origin: NEIGHBOUR });
      expect(answer.headers.get('access-control-allow-origin')).toBeNull();
      const preflight = await fetch(`${origin}${path}`, {
        method: 'OPTIONS',
        headers: { origin: NEIGHBOUR, 'access-control-request-method': 'GET' },
      });
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    },
  );

  it('still serves the app, the contracts and the libraries', async () => {
    expect((await get('/')).status).toBe(200);
    const main = await get('/src/main.tsx');
    expect(main.status).toBe(200);
    const imports = [...(await main.text()).matchAll(/from "(\/[^"]+)"|import "(\/[^"]+)"/g)].map(
      ([, from, side]) => from ?? side ?? '',
    );
    expect(imports.length).toBeGreaterThan(5);
    const contracts = `/@fs${repository}/packages/contracts/src/index.ts`;
    for (const path of [...imports, contracts]) {
      expect((await get(path)).status, path).toBe(200);
    }
  });
});
