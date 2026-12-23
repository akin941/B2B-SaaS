/** Writing the events that belong to no tenant, as the pre-login role. */
import { newId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { z } from 'zod';
import { AuditEntryError } from './diff.ts';
import { clientIpPrefix } from './ip.ts';
import { uuid } from './uuid.ts';

export const PLATFORM_EVENTS = [
  'auth.sign_in',
  'auth.sign_out',
  'auth.session_revoked',
  /** Which one is in no column: only that this person chose another. */
  'auth.active_tenant_changed',
  /** Too many requests of one session: the first refusal of a window, for all of them. */
  'auth.requests_limited',
  'user.created',
  /** A person who had no way to sign in has one now. */
  'user.credential_given',
  'user.disabled',
  'user.enabled',
  'tenant.provisioned',
] as const;

export const REASON_CODES = [
  'bad_credentials',
  'user_disabled',
  'rate_limited',
  'session_expired',
  /** Another session of the same person took its place. */
  'session_limit',
  'by_user',
  'by_admin',
  'conflict',
  'error',
] as const;

export interface PlatformAuditEntry {
  readonly eventKey: (typeof PLATFORM_EVENTS)[number];
  /** `requested`: written before an act that cannot share a transaction with its event. */
  readonly outcome: 'requested' | 'succeeded' | 'failed' | 'denied';
  readonly requestId: string;
  /** Null or absent where nobody is known, as for a sign-in with an unknown address. */
  readonly userId?: string | null;
  readonly reasonCode?: (typeof REASON_CODES)[number];
  /** The caller's address; only its network is stored. */
  readonly clientIp?: string | null;
}

/**
 * How code that has no pre-login database gets an event written. The composition root makes it of
 * `recordPlatformAudit` in a transaction of `app_auth`, and of its log.
 */
export interface PlatformAuditPort {
  readonly record: (entry: PlatformAuditEntry) => Promise<void>;
  /** An event could not be written although what it describes has happened. */
  readonly lost: (error: unknown) => void;
}

/** A transaction of the pre-login role: only its grants let the insert through. */
export type PlatformAuditTx = Pick<TenantTx, '$extendTables'>;

/** Strict: there is no field for an e-mail address, a name or anything a person typed. */
const Entry = z.strictObject({
  eventKey: z.enum(PLATFORM_EVENTS),
  outcome: z.enum(['requested', 'succeeded', 'failed', 'denied']),
  requestId: uuid,
  userId: uuid.nullish(),
  reasonCode: z.enum(REASON_CODES).optional(),
  clientIp: z.string().nullish(),
});

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.platform_audit_event': {
    id: string;
    event_key: string;
    user_id: string | null;
    outcome: string;
    reason_code: string | null;
    request_id: string;
    client_ip_prefix: string | null;
  };
};

/** @throws AuditEntryError for an entry that is not acceptable; the database's error otherwise */
export async function recordPlatformAudit(
  authTx: PlatformAuditTx,
  entry: PlatformAuditEntry,
): Promise<void> {
  const parsed = Entry.safeParse(entry);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
    throw new AuditEntryError('invalid', where.join(', '));
  }
  const { eventKey, outcome, requestId, userId, reasonCode, clientIp } = parsed.data;
  // No RETURNING: the role may not read what it writes.
  await authTx
    .$extendTables<Tables>()
    .insertInto('app.platform_audit_event')
    .values({
      id: newId(),
      event_key: eventKey,
      user_id: userId ?? null,
      outcome,
      reason_code: reasonCode ?? null,
      request_id: requestId,
      client_ip_prefix: clientIpPrefix(clientIp),
    })
    .execute();
}
