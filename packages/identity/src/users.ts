/**
 * People, whatever tenants they belong to: `app.app_user`. Everything here runs as `app_auth`. A
 * look-up and a new person need nobody named; a change opens a transaction for that very person,
 * because the database changes no one else in it.
 */
import { recordPlatformAudit } from '@aibos/audit';
import { AppError, newId, UserId } from '@aibos/contracts';
import type { AuthDb, AuthTx } from '@aibos/db/bootstrap';
import { sql, type ColumnType } from 'kysely';
import { z } from 'zod';
import type { Credential, VerifiedSession } from './auth-port.ts';
import { invalid, isUniqueViolation } from './errors.ts';

export type UserStatus = 'active' | 'disabled';

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.app_user': {
    id: string;
    email: string;
    display_name: string;
    status: UserStatus;
    auth_issuer: string | null;
    auth_subject: string | null;
    version: number;
    updated_at: ColumnType<Date, never, Date>;
  };
};

export interface User {
  readonly id: UserId;
  readonly email: string;
  readonly displayName: string;
  /** A `disabled` person is found, and has no access. */
  readonly status: UserStatus;
  readonly version: number;
}

/** What the authentication port says about a person (ADR-0014). */
export interface Identity {
  readonly issuer: string;
  readonly subject: string;
}

const OUTSIDE_ASCII = /[^ -~]/;
const Email = z.email().max(320);
const DisplayName = z.string().trim().min(1).max(200);
const IdentityInput = z.strictObject({
  issuer: z.string().min(1).max(2000),
  subject: z.string().min(1).max(2000),
});

/**
 * The one spelling an address is stored and looked up in. ASCII only, and checked before the case is
 * changed: the Kelvin sign, for one, lower-cases to an ordinary k and would find somebody else.
 * `toLowerCase` follows no locale, so a capital I becomes i on a Turkish system too.
 *
 * Mail goes to the address that is stored, never to the one that was typed.
 *
 * @throws AppError VALIDATION_FAILED
 */
export function normalizeEmail(email: string): string {
  if (OUTSIDE_ASCII.test(email)) throw invalid('email');
  return email.trim().toLowerCase();
}

/** The stored spelling of what is an address at all; `undefined` for anything else. */
export function parseEmail(email: unknown): string | undefined {
  if (typeof email !== 'string' || OUTSIDE_ASCII.test(email)) return undefined;
  return Email.safeParse(normalizeEmail(email)).data;
}

const COLUMNS = ['id', 'email', 'display_name', 'status', 'version'] as const;
type Row = Pick<Tables['app.app_user'], (typeof COLUMNS)[number]>;

const toUser = ({ id, display_name, ...row }: Row): User => ({
  ...row,
  id: UserId.parse(id),
  displayName: display_name,
});

const users = (tx: AuthTx) => tx.$extendTables<Tables>();

export async function findUserByIdentity(
  tx: AuthTx,
  issuer: string,
  subject: string,
): Promise<User | undefined> {
  const row = await users(tx)
    .selectFrom('app.app_user')
    .select(COLUMNS)
    .where('auth_issuer', '=', issuer)
    .where('auth_subject', '=', subject)
    .executeTakeFirst();
  return row && toUser(row);
}

/** @throws AppError VALIDATION_FAILED for an address with a character outside ASCII */
export async function findUserByEmail(tx: AuthTx, email: string): Promise<User | undefined> {
  const row = await users(tx)
    .selectFrom('app.app_user')
    .select(COLUMNS)
    .where('email', '=', normalizeEmail(email))
    .executeTakeFirst();
  return row && toUser(row);
}

/**
 * Who a session belongs to, asked again on every request. Never makes a person: an identity that
 * nobody has is nobody.
 */
export async function resolveUser(db: AuthDb, session: VerifiedSession): Promise<UserId | null> {
  const { issuer, subject } = session;
  const user = await db.withAuthTx((tx) => findUserByIdentity(tx, issuer, subject));
  return user?.status === 'active' ? user.id : null;
}

export interface NewUser {
  readonly email: string;
  readonly displayName: string;
}

/** @throws AppError VALIDATION_FAILED */
export function checkedUser(input: NewUser): NewUser {
  const email = parseEmail(input.email);
  if (email === undefined) throw invalid('email');
  const displayName = DisplayName.safeParse(input.displayName);
  if (!displayName.success) throw invalid('displayName');
  return { email, displayName: displayName.data };
}

/** What is stored of a credential, if it is one for this address. */
function identityFor({ issuer, subject, email }: Credential, address: string): Identity {
  const identity = IdentityInput.safeParse({ issuer, subject });
  if (!identity.success) throw invalid('identity');
  if (parseEmail(email) !== address) throw invalid('email');
  return identity.data;
}

/**
 * Without a credential the person cannot sign in until `finishUser` gives them one. With it, person
 * and identity are one statement: there is never one without the other.
 *
 * Its event is in the same transaction: `requestId` is that of the request it is part of, and one
 * of its own where there is none.
 *
 * @throws AppError VALIDATION_FAILED, also for a credential of another address; CONFLICT where the
 * address is taken in any letter case, or the identity
 */
export async function createUser(
  tx: AuthTx,
  input: NewUser & { readonly credential?: Credential },
  requestId: string = newId(),
): Promise<User> {
  const { email, displayName } = checkedUser(input);
  const identity = input.credential && identityFor(input.credential, email);
  const row = await users(tx)
    .insertInto('app.app_user')
    .values({
      id: newId(),
      email,
      display_name: displayName,
      status: 'active',
      auth_issuer: identity?.issuer ?? null,
      auth_subject: identity?.subject ?? null,
      version: 1,
    })
    .onConflict((conflict) => conflict.column('email').doNothing())
    .returning(COLUMNS)
    .executeTakeFirst()
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? new AppError('CONFLICT', { field: 'identity' }) : error;
    });
  if (!row) throw new AppError('CONFLICT', { field: 'email' });
  const user = toUser(row);
  const event = { eventKey: 'user.created', outcome: 'succeeded' } as const;
  await recordPlatformAudit(tx, { ...event, requestId, userId: user.id });
  return user;
}

/**
 * Says how a person who has no identity yet signs in. One that is there is never replaced, and a
 * credential for another address is nobody's here: whoever knows its password would become this
 * person. For `finishUser` alone, so not among the exports of the package.
 *
 * @throws AppError VALIDATION_FAILED, also for a credential of another address; NOT_FOUND for the
 * person; CONFLICT where the person has an identity already, or the identity a person
 */
export async function linkIdentity(
  db: AuthDb,
  userId: UserId,
  credential: Credential,
  requestId: string,
): Promise<User> {
  return db.withUserTx(userId, async (tx) => {
    const person = await findSignIn(tx, userId);
    if (!person) throw new AppError('NOT_FOUND');
    // The address of a person never changes (ADR-0025).
    const identity = identityFor(credential, person.email);
    const row = await users(tx)
      .updateTable('app.app_user')
      .set((eb) => ({
        auth_issuer: identity.issuer,
        auth_subject: identity.subject,
        version: eb('version', '+', 1),
        updated_at: sql`now()`,
      }))
      .where('id', '=', userId)
      .where('auth_subject', 'is', null)
      .returning(COLUMNS)
      .executeTakeFirst()
      .catch((error: unknown) => {
        throw isUniqueViolation(error) ? new AppError('CONFLICT', { field: 'identity' }) : error;
      });
    if (!row) throw new AppError('CONFLICT', { field: 'userId' });
    const event = { eventKey: 'user.credential_given', outcome: 'succeeded' } as const;
    await recordPlatformAudit(tx, { ...event, requestId, userId });
    return toUser(row);
  });
}

export async function findUserById(tx: AuthTx, id: UserId): Promise<User | undefined> {
  const row = await users(tx)
    .selectFrom('app.app_user')
    .select(COLUMNS)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && toUser(row);
}

/** How a person signs in, and whether they may. */
export async function findSignIn(
  tx: AuthTx,
  userId: UserId,
): Promise<
  | { readonly email: string; readonly status: UserStatus; readonly subject: string | null }
  | undefined
> {
  const row = await users(tx)
    .selectFrom('app.app_user')
    .select(['email', 'status', 'auth_subject'])
    .where('id', '=', userId)
    .executeTakeFirst();
  return row && { email: row.email, status: row.status, subject: row.auth_subject };
}

/**
 * The change alone, with its event in the same transaction: `setUserStatus` ends the sessions as
 * well, and is what other packages get.
 *
 * @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`; NOT_FOUND
 */
export async function changeStatus(
  db: AuthDb,
  userId: UserId,
  expectedVersion: number,
  status: UserStatus,
  requestId: string,
): Promise<User> {
  return db.withUserTx(userId, async (tx) => {
    const row = await users(tx)
      .updateTable('app.app_user')
      .set((eb) => ({ status, version: eb('version', '+', 1), updated_at: sql`now()` }))
      .where('id', '=', userId)
      .where('version', '=', expectedVersion)
      .returning([...COLUMNS, sql<UserStatus>`old.status`.as('before')])
      .executeTakeFirst();
    if (row) {
      const { before, ...user } = row;
      if (before !== status) {
        const eventKey = status === 'disabled' ? 'user.disabled' : 'user.enabled';
        const event = { eventKey, outcome: 'succeeded', reasonCode: 'by_admin' } as const;
        await recordPlatformAudit(tx, { ...event, requestId, userId });
      }
      return toUser(user);
    }
    throw new AppError((await exists(tx, userId)) ? 'VERSION_CONFLICT' : 'NOT_FOUND');
  });
}

async function exists(tx: AuthTx, userId: UserId): Promise<boolean> {
  const query = users(tx).selectFrom('app.app_user').select('id').where('id', '=', userId);
  return (await query.executeTakeFirst()) !== undefined;
}
