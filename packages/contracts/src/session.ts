/** What the session routes take and give: `/api/v1/session`, `/api/v1/tenant`. */
import { z } from 'zod';
import { MembershipId, UserId } from './context.ts';

/**
 * A body of another form answers 400: a field missing, empty, too long, of another type or unknown.
 * That tells nothing about anybody. Of this form, every refusal is the same `UNAUTHENTICATED`: an
 * address that is none, or nobody's, a wrong password, a disabled person, a limit.
 */
export const SignInBody = z.strictObject({
  email: z.string().min(1).max(320),
  /** No password is longer (packages/identity): a longer text is refused before it costs anything. */
  password: z.string().min(1).max(128),
});
export type SignInBody = z.infer<typeof SignInBody>;

/** A membership and not a tenant: it is looked up among those of the person who is signed in. */
export const ActiveTenantBody = z.strictObject({ membershipId: MembershipId });
export type ActiveTenantBody = z.infer<typeof ActiveTenantBody>;

export const SessionView = z.strictObject({
  person: z.strictObject({ id: UserId, displayName: z.string(), email: z.string() }),
  /** Where the person may work now. Empty for somebody who belongs to no tenant. */
  memberships: z.array(
    z.strictObject({
      id: MembershipId,
      tenant: z.strictObject({ name: z.string(), slug: z.string() }),
    }),
  ),
  /** One of `memberships`. Null: the person has to choose, or there is nothing to choose from. */
  activeMembershipId: MembershipId.nullable(),
});
export type SessionView = z.infer<typeof SessionView>;

export const SignedOut = z.strictObject({ signedOut: z.literal(true) });
export type SignedOut = z.infer<typeof SignedOut>;

/** The active tenant. */
export const TenantView = z.strictObject({
  name: z.string(),
  slug: z.string(),
  locale: z.enum(['tr', 'en']),
});
export type TenantView = z.infer<typeof TenantView>;
