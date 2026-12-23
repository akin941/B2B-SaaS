/** The library as we use it: e-mail and password, sessions in the database, and nothing else. */
import type { AuthDb } from '@aibos/db/bootstrap';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { getSchema } from 'better-auth/db';
import { betterAuth, type BetterAuthOptions } from 'better-auth/minimal';
import { gateAdapter } from './database.ts';

/** Longer than the library's 8: there is no second factor yet. */
export const PASSWORD_LENGTH = { min: 12, max: 128 } as const;

/** The library's own hashing (scrypt). A parameter only so that a test can count the calls. */
export interface Hashing {
  readonly hash: (password: string) => Promise<string>;
  readonly verify: (input: { hash: string; password: string }) => Promise<boolean>;
}
export const LIBRARY_HASHING: Hashing = { hash: hashPassword, verify: verifyPassword };

/** What decides which tables the library wants, apart from who opens a session. */
const FEATURES = {
  emailAndPassword: {
    enabled: true,
    // Its sign-up refuses; people are provisioned (../provisioning.ts).
    disableSignUp: true,
    minPasswordLength: PASSWORD_LENGTH.min,
    maxPasswordLength: PASSWORD_LENGTH.max,
  },
  telemetry: { enabled: false },
} satisfies BetterAuthOptions;

export interface LibraryConfig {
  readonly db: AuthDb;
  readonly secret: string;
  readonly origin: string;
  readonly secureCookies: boolean;
  readonly absoluteSeconds: number;
  readonly hashing: Hashing;
  /** Whether a session may be opened for this subject. */
  readonly mayOpenSession: (subject: string) => Promise<boolean>;
}

/**
 * Its request handler is never handed on (index.ts): no route of the library exists.
 */
export const createLibrary = (config: LibraryConfig) =>
  betterAuth({
    ...FEATURES,
    emailAndPassword: { ...FEATURES.emailAndPassword, password: config.hashing },
    database: gateAdapter(config.db),
    secret: config.secret,
    baseURL: config.origin,
    session: {
      // The absolute limit: the end of a session never moves. index.ts adds the idle limit.
      expiresIn: config.absoluteSeconds,
      disableSessionRefresh: true,
      // A cached session would survive being revoked.
      cookieCache: { enabled: false },
    },
    databaseHooks: {
      session: {
        create: {
          // Whatever asks for a session, a disabled person or a credential of nobody gets none.
          before: ({ userId }) =>
            config.mayOpenSession(userId).then((may) => (may ? undefined : false)),
        },
      },
    },
    advanced: {
      // The browser itself refuses a __Host- cookie that is not Secure, has a domain or a path.
      useSecureCookies: false,
      // Of the cookies it only ever clears: the browser need not know what we use.
      cookiePrefix: 'auth',
      cookies: {
        session_token: { name: config.secureCookies ? '__Host-session' : 'session' },
      },
      defaultCookieAttributes: {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'lax',
        path: '/',
      },
      // Not kept with the session: nobody needs them there.
      ipAddress: { disableIpTracking: true },
    },
    // It limits its own routes, which do not exist. Ours: ../rate-limit.ts.
    rateLimit: { enabled: false },
    // Its messages say why a sign-in failed. What goes wrong is thrown, and reported by the caller.
    logger: { disabled: true },
  });

export interface ExpectedColumn {
  readonly type: string;
  readonly notNull: boolean;
}

/** The tables and columns this version of the library expects, for the test of the migration. */
export function expectedTables(): Map<string, Map<string, ExpectedColumn>> {
  const tables = new Map<string, Map<string, ExpectedColumn>>();
  for (const [table, { fields }] of Object.entries(getSchema(FEATURES))) {
    const columns = new Map([['id', { type: 'string', notNull: true }]]);
    for (const [column, { type, required }] of Object.entries(fields)) {
      columns.set(column, { type: String(type), notNull: required !== false });
    }
    tables.set(table, columns);
  }
  return tables;
}
