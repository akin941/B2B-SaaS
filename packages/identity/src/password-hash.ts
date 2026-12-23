/**
 * Passwords as they are stored: scrypt of node:crypto at OWASP's minimum for it, in a format that
 * names its own parameters, so that they can be raised later without losing anybody's password.
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** What hashes and checks passwords. A parameter of the port only for its tests. */
export interface Hashing {
  readonly hash: (password: string) => Promise<string>;
  readonly verify: (input: { hash: string; password: string }) => Promise<boolean>;
}

interface Parameters {
  /** log2 of N. */
  readonly ln: number;
  readonly r: number;
  readonly p: number;
}

/** 128 * N * r = 128 MiB for as long as one hash takes. */
export const PARAMETERS: Parameters = { ln: 17, r: 8, p: 1 };
/** Of a stored value. Never weaker than ours, and never more memory than two of ours. */
const ACCEPTED = { ln: [17, 18], r: [8, 8], p: [1, 4] } as const;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const STORED = /^\$scrypt\$v=1\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([\w-]{22})\$([\w-]{43})$/;

function derive(password: string, salt: Buffer, { ln, r, p }: Parameters): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  // Node refuses to use more than it is told, and needs a little beyond the memory of the function.
  const options = { N: 2 ** ln, r, p, maxmem: 128 * 2 ** ln * r + 32 * 1024 * 1024 };
  // One spelling of a letter that can be typed in two ways.
  scrypt(password.normalize('NFKC'), salt, KEY_BYTES, options, (error, key) => {
    if (error) reject(error);
    else resolve(key);
  });
  return promise;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, PARAMETERS);
  const { ln, r, p } = PARAMETERS;
  const parameters = `ln=${String(ln)},r=${String(r)},p=${String(p)}`;
  return `$scrypt$v=1$${parameters}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function parse(stored: string) {
  const [, ln, r, p, salt, key] = STORED.exec(stored) ?? [];
  if (salt === undefined || key === undefined) return undefined;
  const parameters = { ln: Number(ln), r: Number(r), p: Number(p) };
  const within = (['ln', 'r', 'p'] as const).every(
    (name) => parameters[name] >= ACCEPTED[name][0] && parameters[name] <= ACCEPTED[name][1],
  );
  if (!within) return undefined;
  return { parameters, salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') };
}

/** `false`, after the same work, for a stored value that is not in our format. */
export async function verifyPassword({
  hash,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  const stored = parse(hash);
  const { salt, parameters } = stored ?? { salt: randomBytes(SALT_BYTES), parameters: PARAMETERS };
  const key = await derive(password, salt, parameters);
  return stored !== undefined && timingSafeEqual(key, stored.key);
}

export const PASSWORD_HASHING: Hashing = { hash: hashPassword, verify: verifyPassword };
