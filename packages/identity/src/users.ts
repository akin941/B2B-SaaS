/**
 * People, whatever tenants they belong to: `app.app_user`. Everything here runs as `app_auth`. A
 * look-up and a new person need nobody named; a change opens a transaction for that very person,
 * because the database changes no one else in it.
 */
import { AppError, newId, UserId } from '@aibos/contracts';
import type { AuthDb, AuthTx } from '@aibos/db/bootstrap';
import { sql, type ColumnType } from 'kysely';
import { z } from 'zod';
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
  if (/[^ -~]/.test(email)) throw invalid('email');
  return email.trim().toLowerCase();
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

/** @throws AppError VALIDATION_FAILED, or CONFLICT where the address is taken in any letter case */
export async function createUser(
  tx: AuthTx,
  input: { readonly email: string; readonly displayName: string },
): Promise<User> {
  const email = Email.safeParse(normalizeEmail(input.email));
  if (!email.success) throw invalid('email');
  const displayName = DisplayName.safeParse(input.displayName);
  if (!displayName.success) throw invalid('displayName');
  const row = await users(tx)
    .insertInto('app.app_user')
    .values({
      id: newId(),
      email: email.data,
      display_name: displayName.data,
      status: 'active',
      auth_issuer: null,
      auth_subject: null,
      version: 1,
    })
    .onConflict((conflict) => conflict.column('email').doNothing())
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!row) throw new AppError('CONFLICT', { field: 'email' });
  return toUser(row);
}

/**
 * Says how a person who has no identity yet signs in. One that is there is never replaced.
 *
 * @throws AppError VALIDATION_FAILED; NOT_FOUND for the person; CONFLICT where the person has an
 * identity already, or the identity a person
 */
export async function linkIdentity(db: AuthDb, userId: UserId, identity: Identity): Promise<User> {
  const parsed = IdentityInput.safeParse(identity);
  if (!parsed.success) throw invalid('identity');
  return db.withUserTx(userId, async (tx) => {
    const row = await users(tx)
      .updateTable('app.app_user')
      .set((eb) => ({
        auth_issuer: parsed.data.issuer,
        auth_subject: parsed.data.subject,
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
    if (row) return toUser(row);
    throw (await exists(tx, userId))
      ? new AppError('CONFLICT', { field: 'userId' })
      : new AppError('NOT_FOUND');
  });
}

/** @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`; NOT_FOUND */
export async function setUserStatus(
  db: AuthDb,
  userId: UserId,
  expectedVersion: number,
  status: UserStatus,
): Promise<User> {
  return db.withUserTx(userId, async (tx) => {
    const row = await users(tx)
      .updateTable('app.app_user')
      .set((eb) => ({ status, version: eb('version', '+', 1), updated_at: sql`now()` }))
      .where('id', '=', userId)
      .where('version', '=', expectedVersion)
      .returning(COLUMNS)
      .executeTakeFirst();
    if (row) return toUser(row);
    throw new AppError((await exists(tx, userId)) ? 'VERSION_CONFLICT' : 'NOT_FOUND');
  });
}

async function exists(tx: AuthTx, userId: UserId): Promise<boolean> {
  const query = users(tx).selectFrom('app.app_user').select('id').where('id', '=', userId);
  return (await query.executeTakeFirst()) !== undefined;
}
