/**
 * Who a request acts for. The types say what a context looks like; only an object issued by
 * `issueTenantContext` (`@aibos/db/bootstrap`) opens a tenant transaction.
 */
import { z } from 'zod';

/** One spelling per id: ids are compared as text in settings, logs and keys. */
export const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const uuid = () => z.string().regex(ID_PATTERN, { error: 'must be a lower-case UUID' });

export const TenantId = uuid().brand('TenantId');
export type TenantId = z.infer<typeof TenantId>;
export const UserId = uuid().brand('UserId');
export type UserId = z.infer<typeof UserId>;
export const MembershipId = uuid().brand('MembershipId');
export type MembershipId = z.infer<typeof MembershipId>;
export const ServiceIdentityId = uuid().brand('ServiceIdentityId');
export type ServiceIdentityId = z.infer<typeof ServiceIdentityId>;
export const RequestId = uuid().brand('RequestId');
export type RequestId = z.infer<typeof RequestId>;

/** A new UUIDv7, the version `uuidv7()` of PostgreSQL 18 produces. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const view = new DataView(bytes.buffer);
  const now = Date.now();
  view.setUint32(0, Math.floor(now / 0x1_0000));
  view.setUint16(4, now % 0x1_0000);
  view.setUint8(6, (view.getUint8(6) & 0x0f) | 0x70);
  view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export type Actor =
  | { readonly type: 'human'; readonly userId: UserId; readonly membershipId: MembershipId }
  | {
      readonly type: 'agent';
      readonly serviceIdentityId: ServiceIdentityId;
      readonly onBehalfOf?: { readonly userId: UserId; readonly membershipId: MembershipId };
    }
  /** Our own code acting without a person, for example `tenant-provisioning`. */
  | { readonly type: 'system'; readonly name: string };

/** No role, permission or scope: those are resolved on every request, never carried along. */
export interface TenantContext {
  readonly tenantId: TenantId;
  readonly actor: Actor;
  readonly requestId: RequestId;
}

const person = { userId: UserId, membershipId: MembershipId };

/** Strict: a field that is not listed is an error, so nothing can be smuggled along. */
export const Actor: z.ZodType<Actor> = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('human'), ...person }),
  z.strictObject({
    type: z.literal('agent'),
    serviceIdentityId: ServiceIdentityId,
    onBehalfOf: z.strictObject(person).exactOptional(),
  }),
  z.strictObject({
    type: z.literal('system'),
    name: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, { error: 'must be a kebab-case name' }),
  }),
]);

export const TenantContext: z.ZodType<TenantContext> = z.strictObject({
  tenantId: TenantId,
  actor: Actor,
  requestId: RequestId,
});
