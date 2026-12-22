/**
 * The property the tenant context relies on. app_auth is used because no other test touches its
 * pool, so two consecutive transactions land on the same server connection.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connect } from './database.ts';

const PROBE = `SELECT current_setting('app.probe', true) AS probe, pg_backend_pid() AS pid`;
let first: pg.Client;
let second: pg.Client;

beforeEach(async () => {
  first = await connect('app_auth', { pooled: true });
  second = await connect('app_auth', { pooled: true });
});

afterEach(async () => {
  await Promise.all([first.end(), second.end()]);
});

async function probe(client: pg.Client): Promise<{ probe: string; pid: number }> {
  const [row] = (await client.query<{ probe: string | null; pid: number }>(PROBE)).rows;
  // An unset custom setting reads as NULL, or as '' once the connection has seen it.
  return { probe: row?.probe ?? '', pid: row?.pid ?? 0 };
}

async function transaction<T>(client: pg.Client, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    return await work();
  } finally {
    await client.query('COMMIT');
  }
}

describe('transaction pooler', () => {
  it('does not carry a session SET into the next transaction on the same connection', async () => {
    const before = await transaction(first, async () => {
      await first.query(`SET app.probe = 'session'`);
      return probe(first);
    });
    expect(before.probe).toBe('session');

    for (const client of [second, first]) {
      const after = await transaction(client, () => probe(client));
      expect(after).toEqual({ probe: '', pid: before.pid });
    }
  });

  it('keeps SET LOCAL inside its own transaction', async () => {
    const inside = await transaction(first, async () => {
      await first.query(`SET LOCAL app.probe = 'local'`);
      return probe(first);
    });
    expect(inside.probe).toBe('local');

    const after = await transaction(second, () => probe(second));
    expect(after).toEqual({ probe: '', pid: inside.pid });
  });

  it('control: without the pooler a session SET does survive the transaction', async () => {
    const direct = await connect('app_auth');
    try {
      await transaction(direct, () => direct.query(`SET app.probe = 'session'`));
      expect((await transaction(direct, () => probe(direct))).probe).toBe('session');
    } finally {
      await direct.end();
    }
  });
});
