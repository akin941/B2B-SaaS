/** People, whatever tenants they belong to: `app.app_user`. Everything here runs as `app_auth`. */
import { AppError, newId, UserId } from '@aibos/contracts';
import type { AuthTx } from '@aibos/db/bootstrap';
import { sql } from 'kysely';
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
    updated_at: Date;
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
 * The one spelling an address is stored and looked up in. `toLowerCase` follows no locale, so a
 * capital I becomes i on a Turkish system too; `toLocaleLowerCase` would make it ı there.
 */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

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
      updated_at: sql`now()`,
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
 * identity already, or the identity a person. After the last one the transaction cannot go on.
 */
export async function linkIdentity(tx: AuthTx, userId: UserId, identity: Identity): Promise<User> {
  const parsed = IdentityInput.safeParse(identity);
  if (!parsed.success) throw invalid('identity');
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
}

/** @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`; NOT_FOUND */
export async function setUserStatus(
  tx: AuthTx,
  userId: UserId,
  expectedVersion: number,
  status: UserStatus,
): Promise<User> {
  const row = await users(tx)
    .updateTable('app.app_user')
    .set((eb) => ({ status, version: eb('version', '+', 1), updated_at: sql`now()` }))
    .where('id', '=', userId)
    .where('version', '=', expectedVersion)
    .returning(COLUMNS)
    .executeTakeFirst();
  if (row) return toUser(row);
  throw new AppError((await exists(tx, userId)) ? 'VERSION_CONFLICT' : 'NOT_FOUND');
}

async function exists(tx: AuthTx, userId: UserId): Promise<boolean> {
  const query = users(tx).selectFrom('app.app_user').select('id').where('id', '=', userId);
  return (await query.executeTakeFirst()) !== undefined;
}
