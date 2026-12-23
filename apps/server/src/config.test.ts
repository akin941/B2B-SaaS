import { describe, expect, it } from 'vitest';
import { ApiEnv, isProxy } from './config.ts';

describe('a trusted proxy', () => {
  it.each(['10.0.0.7', '10.0.0.0/8', '192.168.1.0/24', '10.1.2.3/32', 'fd00::1', 'fd00::/16'])(
    'may be %s',
    (value) => {
      expect(isProxy(value)).toBe(true);
    },
  );

  it.each([
    '0.0.0.0/0',
    '0.0.0.0/1',
    '128.0.0.0/1',
    '10.0.0.0/7',
    '::/0',
    '::/8',
    '2000::/15',
    // Narrow enough by its length, and holds all of IPv4 in its mapped form.
    '::/16',
    '::ffff:0:0/96',
    '10.0.0.0/33',
    '10.0.0.0/08',
    '10.0.0.0/8/8',
    'proxy.example.test',
    '',
  ])('may not be %j', (value) => {
    expect(isProxy(value)).toBe(false);
  });
});

describe('the time limits of the environment', () => {
  const field = (name: keyof typeof ApiEnv.shape, value: string | undefined) =>
    ApiEnv.shape[name].safeParse(value);

  it.each([
    ['HTTP_REQUEST_TIMEOUT_MS', 15_000, '99', '120001'],
    ['HTTP_PORT_TIMEOUT_MS', 5_000, '99', '30001'],
    ['HTTP_HANDLER_MARGIN_MS', 15_000, '10000', '120001'],
    ['DB_TRANSACTION_TIMEOUT_MS', 60_000, '999', '600001'],
  ] as const)('%s defaults to %i and has a range', (name, expected, below, above) => {
    expect(field(name, undefined).data).toBe(expected);
    for (const wrong of [below, above, '0', '-500', 'NaN', 'Infinity', '1.5']) {
      expect(field(name, wrong).success, wrong).toBe(false);
    }
  });
});
