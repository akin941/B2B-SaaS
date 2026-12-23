/** How long an event may be: `publishEvent` and the policy count the same and stop at the same byte. */
import { defineEvent } from '@aibos/contracts';
import { buildTwoTenantFixture } from '@aibos/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventTooLargeError, publishEvent } from '../src/index.ts';
import { databaseBytes, MAX_JOB_BYTES } from '../src/size.ts';
import {
  contextOf,
  makeQueue,
  Noted,
  openDatabase,
  openPools,
  people,
  type Pools,
  type TestDatabase,
} from './support/world.ts';

const { acme, member } = people(buildTwoTenantFixture());
let database: TestDatabase;
let pools: Pools;
beforeAll(async () => {
  database = await openDatabase();
  await makeQueue(database, 'sample.sized');
  pools = await openPools(database.name);
});
afterAll(async () => {
  await pools.close();
  await database.drop();
});

it('is limited in the database to the number that stands in the code', async () => {
  const { rows } = await database.admin.query<{ rule: string }>(
    `SELECT pg_get_expr(polwithcheck, polrelid) AS rule
     FROM pg_policy WHERE polname = 'publish_as_queue'`,
  );
  const limits = [...(rows[0]?.rule ?? '').matchAll(/octet_length\(.*?::text\) <= (\d+)/g)];
  expect(limits.map(([, limit]) => Number(limit))).toEqual([MAX_JOB_BYTES]);
});

it('is counted as the database counts it', async () => {
  const digits = [1, 1.5, 1.234567890123456, 9.99999999];
  const exponents = [-324, -323, -300, -20, -7, -6, -1, 0, 1, 5, 15, 16, 17, 20, 21, 22, 100, 307];
  const numbers = exponents.flatMap((exponent) =>
    digits.flatMap((digit) =>
      [1, -1].map((sign) => sign * Number(`${String(digit)}e${String(exponent)}`)),
    ),
  );
  const strings = [
    ...['', 'plain', 'a,b:c', '1e308', 'say "1e308", or \\', '\\"', 'ğüşıöç', '\u{1f600}'],
    ...['\u0001', '\b\t\n\f\r\u001f\u007f\u2028', '{"a": [1e21]}'],
  ];
  const values = [
    ...[...numbers, Number.MAX_VALUE, Number.MIN_VALUE, -0, ...strings, true, null],
    ...[[], {}, [[], {}], { a: 1e21, 'b:,"1e21"': [1e-7, 'x'] }, [1e308, -1e-300, { c: null }]],
  ];
  const texts = values.map((value) => JSON.stringify(value));
  const { rows } = await database.admin.query<{ bytes: number }>(
    `SELECT octet_length(json::jsonb::text) AS bytes
     FROM unnest($1::text[]) WITH ORDINALITY AS t(json, place) ORDER BY place`,
    [texts],
  );
  const counted = texts.map((text) => ({ text, bytes: databaseBytes(text) }));
  expect(counted).toEqual(texts.map((text, i) => ({ text, bytes: rows[i]?.bytes })));
});

describe('through publishEvent', () => {
  const inAcme = async (word: string) => {
    const Sized = defineEvent({
      ...{ type: Noted.type, version: 3 },
      payload: z.strictObject({ word: z.enum([word]) }),
    });
    const ctx = contextOf(pools.db, acme, member);
    return pools.db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, Sized, { word }));
  };
  const bytesOf = async (eventId: string) =>
    (
      await database.admin.query<{ bytes: number }>(
        'SELECT octet_length(data::text) AS bytes FROM pgboss.job WHERE id = $1',
        [eventId],
      )
    ).rows[0]?.bytes;

  // Two bytes for a letter, six for a control character: bytes are counted, not characters.
  it.each([
    ['letters', 'a', 1],
    ['letters of two bytes', 'ş', 2],
    ['characters written as six', '\u0001', 6],
  ])('is taken at the limit and not one byte over: %s', async (_, character, size) => {
    const room = MAX_JOB_BYTES - ((await bytesOf(await inAcme('a'))) ?? 0) + 1;
    const full = character.repeat(Math.floor(room / size)) + 'a'.repeat(room % size);
    expect(await bytesOf(await inAcme(full))).toBe(MAX_JOB_BYTES);

    const before = await database.admin.query('SELECT FROM pgboss.job');
    const error: unknown = await inAcme(`${full}a`).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(EventTooLargeError);
    expect((error as Error).message).toBe(
      `${Noted.type} is longer than 16384 bytes: an event carries ids, not data`,
    );
    expect((await database.admin.query('SELECT FROM pgboss.job')).rows).toHaveLength(
      before.rows.length,
    );
  });

  it('is counted with its numbers written out', async () => {
    const Many = defineEvent({
      ...{ type: Noted.type, version: 4 },
      payload: z.strictObject({ all: z.array(z.number()).max(100) }),
    });
    const ctx = contextOf(pools.db, acme, member);
    const publish = (count: number) =>
      pools.db.withTenantTx(ctx, (tx) =>
        publishEvent(tx, ctx, Many, { all: Array.from({ length: count }, () => 1e308) }),
      );
    // 311 bytes each, though 6 or 7 on the way.
    expect(await bytesOf(await publish(50))).toBeLessThanOrEqual(MAX_JOB_BYTES);
    await expect(publish(53)).rejects.toThrow(EventTooLargeError);
  });
});
