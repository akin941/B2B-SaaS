/**
 * What each mode reads from the environment. A secret is a file named by `NAME_FILE`; a mode reads
 * only the variables of its own schema, so `api` never opens the owner's password.
 */
import { secret } from '@aibos/config';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const database = {
  DB_HOST: z.string().min(1),
  DB_PORT: integer(1, 65_535),
  DB_NAME: z.string().min(1),
};

/** `address` or `address/prefix`. Not a prefix of 0: that trusts everyone. */
function isNetwork(value: string): boolean {
  const [address = '', prefix, ...more] = value.split('/');
  const family = isIP(address);
  if (family === 0 || more.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^[1-9]\d{0,2}$/.test(prefix)) return false;
  try {
    new BlockList().addSubnet(address, Number(prefix), family === 4 ? 'ipv4' : 'ipv6');
    return true;
  } catch {
    return false;
  }
}

const networks = z
  .string()
  .default('')
  .transform((list) => list.split(',').flatMap((part) => (part.trim() ? [part.trim()] : [])))
  .refine((list) => list.every(isNetwork));

export const ApiEnv = z.object({
  ...database,
  DB_USER: z.string().min(1),
  DB_PASSWORD: secret(),
  DB_TRANSACTION_TIMEOUT_MS: integer(1_000, 600_000).default(60_000),
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  HTTP_PORT: integer(0, 65_535).default(3000),
  HTTP_BODY_LIMIT_BYTES: integer(1, 10 * 1024 * 1024).default(256 * 1024),
  HTTP_MAX_JSON_DEPTH: integer(1, 128).default(32),
  HTTP_HEADERS_TIMEOUT_MS: integer(100, 60_000).default(10_000),
  HTTP_TRUSTED_PROXIES: networks,
});

export const MigrateEnv = z.object({
  ...database,
  DB_OWNER_USER: z.string().min(1).default('app_owner'),
  DB_OWNER_PASSWORD: secret(),
});
