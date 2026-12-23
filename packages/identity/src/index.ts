// Auth port, users, memberships, service identities and delegation.
export { finishUser, provisionUser, setUserStatus, type Accounts } from './accounts.ts';
export type { AuthPort, Credential, SignInResult, VerifiedSession } from './auth-port.ts';
export { AuthConfigError, AuthEnv, authSettings, type AuthSettings } from './config.ts';
export { AuthBusyError } from './hash-slots.ts';
export {
  createMembership,
  listMembershipsForUser,
  setMembershipStatus,
  type AvailableTenant,
  type Membership,
  type MembershipStatus,
} from './memberships.ts';
export {
  createUser,
  findUserByEmail,
  findUserByIdentity,
  normalizeEmail,
  resolveUser,
  type NewUser,
  type User,
  type UserStatus,
} from './users.ts';
export type {
  ResolvedSession,
  SessionRequest,
  SessionResolver,
  TenantContextResolver,
} from './session.ts';
