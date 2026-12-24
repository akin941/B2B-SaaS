import { describe, expect, it } from 'vitest';
import { ApiEnv, isProxy } from './config.ts';

describe('a trusted proxy', () => {
  it.each([
    ...['10.0.0.7', '10.0.0.0/8', '192.168.1.0/24', '10.1.2.3/32', 'fd00::1', 'fd00::/16'],
    ...['::ffff:10.0.0.0/104', '::ffff:10.1.2.3', '2001:db8::/32'],
  ])('may be %s', (value) => {
    expect(isProxy(value)).toBe(true);
  });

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
    // Two of these would trust every IPv4 address.
    '::ffff:0.0.0.0/97',
    '::ffff:128.0.0.0/97',
    '::ffff:10.0.0.0/103',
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

describe('the host to listen on', () => {
  const host = (value: string | undefined) => ApiEnv.shape.HTTP_HOST.safeParse(value);

  it('defaults to the loopback address', () => {
    expect(host(undefined).data).toBe('127.0.0.1');
  });

  it.each(['127.0.0.1', '0.0.0.0', '::1', '::'])('may be the address %s', (value) => {
    expect(host(value).success).toBe(true);
  });

  it.each(['localhost', 'ip6-localhost', 'server.example.test', '127.0.0.1:80', ''])(
    'may not be %j',
    (value) => {
      expect(host(value).success).toBe(false);
    },
  );
});

describe('the limits of a session', () => {
  it.each([
    ['HTTP_SESSION_REQUESTS_PER_MINUTE', 600, 10, 100_000],
    ['HTTP_SESSION_DENIALS_PER_MINUTE', 30, 1, 10_000],
  ] as const)('%s defaults to %i and has a range', (name, expected, least, most) => {
    const field = (value?: string) => ApiEnv.shape[name].safeParse(value);
    expect(field().data).toBe(expected);
    for (const good of [least, most]) expect(field(String(good)).data).toBe(good);
    const odd = [least - 1, most + 1, '-1', '0', '1.5', 'NaN', 'Infinity', 'many', '', ' ', '10m'];
    for (const wrong of odd) expect(field(String(wrong)).success, String(wrong)).toBe(false);
  });
});

describe('the pre-login role', () => {
  it('is app_auth unless said otherwise, and has a secret of its own', () => {
    expect(ApiEnv.shape.DB_AUTH_USER.parse(undefined)).toBe('app_auth');
    expect(ApiEnv.shape.DB_AUTH_PASSWORD.safeParse(undefined).success).toBe(false);
  });
});
