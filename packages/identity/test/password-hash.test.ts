import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, PARAMETERS, verifyPassword } from '../src/password-hash.ts';
import { randomPassword } from './support/database.ts';

/** A stored value as somebody else would write it. */
const stored = (password: string, ln: number, r: number, p: number, prefix = '$scrypt$v=1$') => {
  const salt = Buffer.alloc(16, 7);
  const N = 2 ** ln;
  const key = scryptSync(password, salt, 32, { N, r, p, maxmem: 256 * N * r });
  const parameters = `ln=${String(ln)},r=${String(r)},p=${String(p)}`;
  return `${prefix}${parameters}$${salt.toString('base64url')}$${key.toString('base64url')}`;
};

// Each hash takes 128 MiB and a good part of a second, more on a busy machine.
describe('a stored password', { timeout: 60_000 }, () => {
  it('is scrypt at the minimum of OWASP, and says so itself', async () => {
    expect(PARAMETERS).toEqual({ ln: 17, r: 8, p: 1 });
    const password = randomPassword().reveal();
    const [one, other] = [await hashPassword(password), await hashPassword(password)];
    expect(one).toMatch(/^\$scrypt\$v=1\$ln=17,r=8,p=1\$[\w-]{22}\$[\w-]{43}$/);
    // A salt of its own each time.
    expect(one).not.toBe(other);
    // By the function itself, not only by our own reading of what we wrote.
    const [salt = '', key] = one.split('$').slice(-2);
    const options = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
    const expected = scryptSync(password, Buffer.from(salt, 'base64url'), 32, options);
    expect(key).toBe(expected.toString('base64url'));

    expect(await verifyPassword({ hash: one, password })).toBe(true);
    expect(await verifyPassword({ hash: one, password: `${password}x` })).toBe(false);
  });

  it('is checked with the parameters it names, which may be raised later', async () => {
    const password = randomPassword().reveal();
    const hash = stored(password, 17, 8, 2);
    expect(await verifyPassword({ hash, password })).toBe(true);
    const other = hash.replace('p=2', 'p=1');
    expect(await verifyPassword({ hash: other, password })).toBe(false);
  });

  it('is the same for one letter typed in two ways', async () => {
    const password = `${randomPassword().reveal()}\u015F`;
    const hash = await hashPassword(password);
    expect(await verifyPassword({ hash, password: password.normalize('NFD') })).toBe(true);
  });

  it.each<[string, (password: string) => string]>([
    ['without our prefix', (password) => stored(password, 17, 8, 1, '')],
    ['of another version', (password) => stored(password, 17, 8, 1, '$scrypt$v=2$')],
    ['weaker than ours', (password) => stored(password, 14, 8, 1)],
    ['with another block size', (password) => stored(password, 17, 4, 1)],
    [
      'that would take too much memory',
      () => `$scrypt$v=1$ln=30,r=8,p=1$${'A'.repeat(22)}$${'A'.repeat(43)}`,
    ],
    ['with more passes than we accept', (password) => stored(password, 17, 8, 5)],
    [
      'of the library',
      (password) => {
        const salt = '00'.repeat(16);
        const options = { N: 16_384, r: 16, p: 1, maxmem: 128 * 16_384 * 32 };
        return `${salt}:${scryptSync(password, salt, 64, options).toString('hex')}`;
      },
    ],
    ['that is the password', (password) => password],
    ['that is empty', () => ''],
  ])('%s is refused, even for the right password', async (_, make) => {
    const password = randomPassword().reveal();
    expect(await verifyPassword({ hash: make(password), password })).toBe(false);
  });

  it('that cannot be read costs as much as one that can', async () => {
    const password = randomPassword().reveal();
    const before = process.resourceUsage().userCPUTime;
    await verifyPassword({ hash: '', password });
    // Microseconds of work, not time on the clock: nothing at all would be next to none.
    expect(process.resourceUsage().userCPUTime - before).toBeGreaterThan(20_000);
  });
});
