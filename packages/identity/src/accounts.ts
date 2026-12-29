/**
 * A person together with their way to sign in. The two are kept by different owners and cannot be
 * written at once, so the order says what a failure in between leaves: never somebody who can sign
 * in and should not.
 */
import type { Secret } from '@aibos/config';
import { AppError, newId, type UserId } from '@aibos/contracts';
import type { AuthDb } from '@aibos/db/bootstrap';
import type { AuthPort, Credential } from './auth-port.ts';
import {
  changeStatus,
  checkedUser,
  createUser,
  findSignIn,
  findUserByEmail,
  findUserByIdentity,
  linkIdentity,
  type NewUser,
  type User,
  type UserStatus,
} from './users.ts';

export interface Accounts {
  readonly db: AuthDb;
  readonly auth: AuthPort;
}

/**
 * Makes a person who can sign in with this password. First the credential, which opens no session
 * while it is nobody's; then the person with its identity, in one statement.
 *
 * It is for operators and for an invitation later: nobody makes an account for themselves.
 * `requestId`: as for `createUser`.
 *
 * @throws AppError VALIDATION_FAILED; CONFLICT where the address is a person's already, also one
 * without a way to sign in (`finishUser`), or where a credential was made for it minutes ago
 */
export async function provisionUser(
  accounts: Accounts,
  input: NewUser & { readonly password: Secret },
  requestId: string = newId(),
): Promise<User> {
  const { db, auth } = accounts;
  // Before there is anything to take back.
  const person = checkedUser(input);
  if (await db.withAuthTx((tx) => findUserByEmail(tx, person.email))) {
    throw new AppError('CONFLICT', { field: 'email' });
  }
  const credential = await auth.createCredential({
    email: person.email,
    password: input.password,
  });
  return withCredential(accounts, credential, () =>
    db.withAuthTx((tx) => createUser(tx, { ...person, credential }, requestId)),
  );
}

/**
 * Gives a person who has no way to sign in their first one. The only way to finish a person who
 * was made without: signing in never does it. The caller answers for the address being theirs. The
 * event is written with the identity; `requestId`: as for `createUser`.
 *
 * @throws AppError NOT_FOUND; VALIDATION_FAILED; CONFLICT where they have one already
 */
export async function finishUser(
  accounts: Accounts,
  userId: UserId,
  password: Secret,
  requestId: string = newId(),
): Promise<User> {
  const { db, auth } = accounts;
  const person = await db.withAuthTx((tx) => findSignIn(tx, userId));
  if (!person) throw new AppError('NOT_FOUND');
  if (person.subject !== null) throw new AppError('CONFLICT', { field: 'userId' });
  const credential = await auth.createCredential({ email: person.email, password });
  return withCredential(accounts, credential, () =>
    linkIdentity(db, userId, credential, requestId),
  );
}

/** Runs `write`, which gives the identity to a person, and takes the credential back if it did not. */
async function withCredential(
  { db, auth }: Accounts,
  { issuer, subject }: Credential,
  write: () => Promise<User>,
): Promise<User> {
  try {
    return await write();
  } catch (error) {
    // A connection lost during COMMIT does not say whether it was committed. Look, never repeat.
    // Without an answer the credential stays: it is a complete person's, or nobody's.
    const found = await db
      .withAuthTx((tx) => findUserByIdentity(tx, issuer, subject))
      .catch(() => {
        throw error;
      });
    if (found) return found;
    // The first failure is the one to report. A credential that stays is nobody's.
    await auth.deleteCredential(subject).catch(() => undefined);
    throw error;
  }
}

/**
 * Whether a person may use the product. Disabling ends their sessions; a disabled person's session
 * is refused in any case, so a failure to end them is reported and harms nothing. It is made up for
 * before they are let in again: otherwise an old session would come back to life.
 *
 * @throws AppError VERSION_CONFLICT where the record is not at `expectedVersion`; NOT_FOUND
 */
export async function setUserStatus(
  { db, auth }: Accounts,
  userId: UserId,
  expectedVersion: number,
  status: UserStatus,
  requestId: string = newId(),
): Promise<User> {
  const before = await db.withAuthTx((tx) => findSignIn(tx, userId));
  if (!before) throw new AppError('NOT_FOUND');
  const { subject } = before;
  if (status === 'active' && before.status === 'disabled' && subject !== null) {
    await auth.revokeAllSessions(subject);
  }
  const user = await changeStatus(db, userId, expectedVersion, status, requestId);
  if (status === 'disabled' && subject !== null) await auth.revokeAllSessions(subject);
  return user;
}
