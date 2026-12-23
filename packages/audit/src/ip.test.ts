import { describe, expect, it } from 'vitest';
import { clientIpPrefix } from './ip.ts';

describe('clientIpPrefix', () => {
  it.each([
    ['203.0.113.77', '203.0.113.0/24'],
    ['10.0.0.1', '10.0.0.0/24'],
    ['2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff', '2001:db8:aaaa::/48'],
    ['2001:0DB8:00AA::1', '2001:db8:aa::/48'],
    ['2001:db8::1', '2001:db8:0::/48'],
    ['::1', '0:0:0::/48'],
    ['::', '0:0:0::/48'],
    ['fe80::1%eth0', 'fe80:0:0::/48'],
    ['64:ff9b::203.0.113.77', '64:ff9b:0::/48'],
    // IPv4-mapped, in either spelling, is IPv4.
    ['::ffff:203.0.113.77', '203.0.113.0/24'],
    ['::FFFF:cb00:714d', '203.0.113.0/24'],
    ['0:0:0:0:0:ffff:203.0.113.77', '203.0.113.0/24'],
    // 6to4: the IPv4 address is in the second and third group.
    ['2002:cb00:714d::1', '203.0.113.0/24'],
    ['2002:CB00:714D:1:2:3:4:5', '203.0.113.0/24'],
  ])('keeps the network of %s', (address, prefix) => {
    expect(clientIpPrefix(address)).toBe(prefix);
  });

  it.each([
    '',
    'localhost',
    '203.0.113.256',
    '203.0.113.7/24',
    '203.0.113.7, 10.0.0.1',
    'someone@example.test',
    null,
    undefined,
  ])('gives null for %j', (address) => {
    expect(clientIpPrefix(address)).toBeNull();
  });
});
