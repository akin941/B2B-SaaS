/** `pnpm db:seed` as a process: it fails, and says why, where it refuses. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const repository = resolve(import.meta.dirname, '../../..');

// Nothing is connected to: the refusal comes first. Seeding itself is tested in packages/testing,
// and the passwords in scripts/dev/seed.db.test.ts.
it.each([
  ['a host that is not loopback', { AIBOS_DB_HOST: 'db.internal.example' }],
  ['a project that is not for development or CI', { COMPOSE_PROJECT_NAME: 'aibos-prod' }],
])('exits with a failure for %s', (_, override) => {
  const run = spawnSync(process.execPath, ['scripts/dev/seed.ts'], {
    cwd: repository,
    env: { ...process.env, ...override },
    encoding: 'utf8',
  });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('db:seed: failed: db:seed runs only against a loopback host');
  expect(run.stdout).toBe('');
});
