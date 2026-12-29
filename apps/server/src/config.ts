/**
 * What each mode reads from the environment. A secret is a file named by `NAME_FILE`; a mode reads
 * only the variables of its own schema, so `api` never opens the owner's password.
 */
import { secret } from '@aibos/config';
import { POOL_WAIT_MS } from '@aibos/db/bootstrap';
import { AuthEnv } from '@aibos/identity';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const database = {
  DB_HOST: z.string().min(1),
  DB_PORT: integer(1, 65_535),
  DB_NAME: z.string().min(1),
};

/** The narrowest prefixes that are refused are wider than any network of proxies. */
const MIN_PREFIX = { 4: 8, 6: 16 } as const;

/** Whether an IPv6 address is an IPv4 address in its mapped form. */
function isMapped(address: string): boolean {
  const mapped = new BlockList();
  mapped.addSubnet('::ffff:0.0.0.0', 96, 'ipv6');
  return mapped.check(address, 'ipv6');
}

/** Whether an IPv6 network holds every IPv4 address in its mapped form, `::ffff:a.b.c.d`. */
function holdsAllIpv4(address: string, prefix: number): boolean {
  const network = new BlockList();
  network.addSubnet(address, prefix, 'ipv6');
  return ['::ffff:0.0.0.1', '::ffff:255.255.255.254'].every((end) => network.check(end, 'ipv6'));
}

/** `address`, or `address/prefix` of a network narrow enough to hold proxies alone. */
export function isProxy(value: string): boolean {
  const [address = '', prefix, ...more] = value.split('/');
  const family = isIP(address);
  if ((family !== 4 && family !== 6) || more.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^[1-9]\d{0,2}$/.test(prefix)) return false;
  const bits = Number(prefix);
  if (bits < MIN_PREFIX[family] || bits > (family === 4 ? 32 : 128)) return false;
  if (family === 4) return true;
  // In the mapped range a prefix counts from bit 96: /104 is a /8 of IPv4.
  return isMapped(address) ? bits >= 96 + MIN_PREFIX[4] : !holdsAllIpv4(address, bits);
}

const networks = z
  .string()
  .default('')
  .transform((list) => list.split(',').flatMap((part) => (part.trim() ? [part.trim()] : [])))
  .refine((list) => list.every(isProxy));

export const ApiEnv = z.object({
  ...database,
  DB_USER: z.string().min(1),
  DB_PASSWORD: secret(),
  DB_TRANSACTION_TIMEOUT_MS: integer(1_000, 600_000).default(60_000),
  /** The pre-login role: another account and secret than the ones above. */
  DB_AUTH_USER: z.string().min(1).default('app_auth'),
  DB_AUTH_PASSWORD: secret(),
  /** `AUTH_ORIGIN` is also the one origin whose pages may change anything. */
  ...AuthEnv,
  // An address, not a name: a name can stand for several.
  HTTP_HOST: z
    .string()
    .refine((host) => isIP(host) !== 0)
    .default('127.0.0.1'),
  HTTP_PORT: integer(0, 65_535).default(3000),
  HTTP_BODY_LIMIT_BYTES: integer(1, 10 * 1024 * 1024).default(256 * 1024),
  HTTP_MAX_JSON_DEPTH: integer(1, 128).default(32),
  HTTP_HEADERS_TIMEOUT_MS: integer(100, 60_000).default(10_000),
  /** For receiving a request, headers and body. */
  HTTP_REQUEST_TIMEOUT_MS: integer(100, 120_000).default(15_000),
  /** For the session, tenant and policy ports together. */
  HTTP_PORT_TIMEOUT_MS: integer(100, 30_000).default(5_000),
  /** What a handler gets beyond the transaction limit: more than the gate waits for a connection. */
  HTTP_HANDLER_MARGIN_MS: integer(POOL_WAIT_MS + 1, 120_000).default(15_000),
  HTTP_TRUSTED_PROXIES: networks,
  /** Of one session. A busy person makes some 200: a screen every few seconds, up to ten each. */
  HTTP_SESSION_REQUESTS_PER_MINUTE: integer(10, 100_000).default(600),
  /** Of one session: the screens hide what is not allowed, so there are hardly any. */
  HTTP_SESSION_DENIALS_PER_MINUTE: integer(1, 10_000).default(30),
});

/** Its own schema: the worker serves nobody, so it knows no address, origin or signing secret. */
export const WorkerEnv = z.object({
  /** Straight to PostgreSQL, not to a pooler. */
  ...database,
  DB_USER: z.string().min(1),
  DB_PASSWORD: secret(),
  DB_TRANSACTION_TIMEOUT_MS: integer(1_000, 600_000).default(60_000),
  /** The job library has a role of its own, which reaches the queue and nothing else. */
  DB_QUEUE_USER: z.string().min(1).default('app_queue'),
  DB_QUEUE_PASSWORD: secret(),
});

export const MigrateEnv = z.object({
  ...database,
  DB_OWNER_USER: z.string().min(1).default('app_owner'),
  DB_OWNER_PASSWORD: secret(),
});
