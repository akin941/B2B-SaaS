/** The library as we use it: e-mail and password, sessions in the database, and nothing else. */
import type { AuthDb } from '@aibos/db/bootstrap';
import { getSchema } from 'better-auth/db';
import { betterAuth, type BetterAuthOptions } from 'better-auth/minimal';
import type { Hashing } from '../password-hash.ts';
import { gateAdapter } from './database.ts';

/** Longer than the library's 8: there is no second factor yet. */
export const PASSWORD_LENGTH = { min: 12, max: 128 } as const;

/**
 * The browser itself refuses a cookie of exactly the first name that is not for this very host; one
 * whose name only looks like it is told apart by cookie-header.ts.
 */
export const sessionCookieName = (secureCookies: boolean): string =>
  secureCookies ? '__Host-session' : 'session';

export interface LibraryConfig {
  readonly db: AuthDb;
  readonly secret: string;
  readonly origin: string;
  readonly secureCookies: boolean;
  readonly absoluteSeconds: number;
  readonly hashing: Hashing;
  /** Whether this session, which is not written yet, may be. */
  readonly mayOpenSession: (session: { userId: string; token: string }) => Promise<boolean>;
}

/** Everything the library is told: also what the test of the migration asks it for tables with. */
export const libraryOptions = (config: LibraryConfig) =>
  ({
    emailAndPassword: {
      enabled: true,
      // Its sign-up refuses; people are provisioned (../accounts.ts).
      disableSignUp: true,
      minPasswordLength: PASSWORD_LENGTH.min,
      maxPasswordLength: PASSWORD_LENGTH.max,
      password: config.hashing,
    },
    telemetry: { enabled: false },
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
          before: async ({ userId, token }: { userId: string; token: string }) =>
            (await config.mayOpenSession({ userId, token })) ? undefined : false,
        },
      },
    },
    advanced: {
      // The browser itself refuses a __Host- cookie that is not Secure, has a domain or a path.
      useSecureCookies: false,
      // Of the cookies it only ever clears: the browser need not know what we use.
      cookiePrefix: 'auth',
      cookies: {
        session_token: { name: sessionCookieName(config.secureCookies) },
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
  }) satisfies BetterAuthOptions;

/** Its request handler is never handed on (index.ts): no route of the library exists. */
export const createLibrary = (config: LibraryConfig) => betterAuth(libraryOptions(config));

/**
 * The tables this version of the library makes with our options, as facts to compare with the
 * database: columns, keys, references and indexes. Throws for anything it does not know to say.
 */
export function expectedSchema(config: LibraryConfig): string[] {
  const facts: string[] = [];
  for (const [table, { fields, indexes = [] }] of Object.entries(
    getSchema(libraryOptions(config)),
  )) {
    if (indexes.length > 0)
      throw new Error(`${table}: indexes of several columns are not compared`);
    facts.push(`column ${table}.id string NOT NULL`, `primary key ${table}(id)`);
    for (const [column, field] of Object.entries(fields)) {
      const { type, required, unique, index, references } = field;
      facts.push(
        `column ${table}.${column} ${String(type)}${required === false ? '' : ' NOT NULL'}`,
      );
      if (unique) facts.push(`unique ${table}(${column})`);
      if (index) facts.push(`index ${table}(${column})`);
      if (references) {
        const { model, field: target, onDelete = 'no action' } = references;
        facts.push(`reference ${table}(${column}) to ${model}(${target}) on delete ${onDelete}`);
      }
    }
  }
  return facts.sort();
}
