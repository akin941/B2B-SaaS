/**
 * `pnpm test:browser`, after `pnpm db:up`: migrates and seeds the Compose database, starts the API
 * and the built web app on loopback, runs the browser suite against them and stops both.
 * The browser is one that is installed already: AIBOS_BROWSER_PATH names its executable.
 * `pnpm test:browser -- <command…>` runs that command against the two servers instead.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { composeDirectory, localEnv, repositoryRoot } from '../../packages/db/src/local-env.ts';

const env = localEnv();
const secrets = join(composeDirectory, '.secrets');
const apiPort = env['AIBOS_API_PORT'] ?? '3000';
const webPort = env['AIBOS_WEB_PORT'] ?? '4173';
const apiUrl = `http://127.0.0.1:${apiPort}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const servers: ChildProcess[] = [];

function run(command: string, args: readonly string[], extra: Record<string, string> = {}): number {
  const done = spawnSync(command, args, {
    cwd: repositoryRoot,
    stdio: 'inherit',
    env: { ...process.env, ...extra },
  });
  return done.status ?? 1;
}

function must(command: string, args: readonly string[]): void {
  if (run(command, args) !== 0) throw new Error(`failed: ${command} ${args.join(' ')}`);
}

/** Node itself, so that a signal reaches the server and not a wrapper around it. */
function start(cwd: string, args: readonly string[], extra: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, ...extra },
  });
  servers.push(child);
  return child;
}

/** Until `url` answers; fails when the server that should answer has ended, or after a minute. */
async function ready(url: string, server: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`the server for ${url} ended`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(250);
  }
  throw new Error(`no answer from ${url}`);
}

async function main(): Promise<number> {
  const separator = process.argv.indexOf('--');
  const instead = separator < 0 ? [] : process.argv.slice(separator + 1);
  const browser = env['AIBOS_BROWSER_PATH'];
  if (!browser || !existsSync(browser)) {
    throw new Error('AIBOS_BROWSER_PATH must name an installed Chromium or Chrome');
  }

  // For the log: which browser this run used.
  console.log(`browser-tests: ${browser}`);
  must(browser, ['--version']);
  must('pnpm', ['run', 'db:migrate']);
  must('pnpm', ['run', 'db:sync-catalogue']);
  // A database that was seeded before is used as it is: its passwords are in the file.
  if (run('pnpm', ['run', 'db:seed']) !== 0 && !existsSync(join(secrets, 'fixture-users.json'))) {
    throw new Error('the database could not be seeded and there are no passwords');
  }
  must('pnpm', ['--filter', '@aibos/web', 'run', 'build']);

  const api = start(repositoryRoot, ['apps/server/src/main.ts', 'api'], {
    DB_HOST: env['AIBOS_DB_HOST'] ?? '127.0.0.1',
    DB_PORT: env['AIBOS_POOLER_PORT'] ?? '56432',
    DB_NAME: 'aibos',
    DB_USER: 'app_runtime',
    DB_PASSWORD_FILE: join(secrets, 'app_runtime_password'),
    DB_AUTH_PASSWORD_FILE: join(secrets, 'app_auth_password'),
    AUTH_SECRET_FILE: join(secrets, 'auth_secret'),
    // What the browser sees: the web server passes its Origin header on.
    AUTH_ORIGIN: webUrl,
    AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
    HTTP_PORT: apiPort,
  });
  await ready(`${apiUrl}/api/v1/health/ready`, api);
  const app = join(repositoryRoot, 'apps/web');
  const web = start(app, ['node_modules/vite/bin/vite.js', 'preview'], {
    AIBOS_API_URL: apiUrl,
    AIBOS_WEB_PORT: webPort,
  });
  await ready(webUrl, web);

  const [command = 'pnpm', ...args] =
    instead.length > 0 ? instead : ['pnpm', '--filter', '@aibos/web', 'exec', 'playwright', 'test'];
  // Not spawnSync: the servers' output is still read while the command runs.
  return new Promise((resolve) => {
    spawn(command, args, {
      cwd: repositoryRoot,
      stdio: 'inherit',
      env: { ...process.env, AIBOS_WEB_URL: webUrl, AIBOS_BROWSER_PATH: browser },
    }).on('close', (status) => {
      resolve(status ?? 1);
    });
  });
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`browser-tests: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  for (const server of servers) server.kill('SIGTERM');
}
