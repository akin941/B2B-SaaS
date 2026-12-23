// `pnpm db:migrate` looks in packages/ and modules/: the PoC schema must never reach a database
// that way. Run against the Compose database itself, which it migrates.
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { POC_MIGRATIONS } from '../src/world.ts';

const SCHEMAS = `SELECT to_regnamespace('poc') IS NOT NULL AS poc,
  to_regnamespace('migrations') IS NOT NULL AS journal`;

async function schemas(client: pg.Client) {
  try {
    const { rows } = await client.query<{ poc: boolean; journal: boolean }>(SCHEMAS);
    return rows[0];
  } finally {
    await client.end();
  }
}

describe('pnpm db:migrate', () => {
  it('creates no poc schema', async () => {
    const run = spawnSync('pnpm', ['run', 'db:migrate'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    const client = new pg.Client(localConnection({ role: 'superuser' }));
    await client.connect();
    // The journal shows that the command really ran against this database.
    expect(await schemas(client)).toEqual({ poc: false, journal: true });
  });

  it('would be seen: the PoC root does create the schema', async () => {
    const scratch = await createScratchDatabase({ migrationRoots: [POC_MIGRATIONS] });
    try {
      expect(await schemas(await scratch.connect('superuser'))).toEqual({
        poc: true,
        journal: true,
      });
    } finally {
      await scratch.drop();
    }
  });
});
