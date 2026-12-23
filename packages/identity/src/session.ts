/** The ports that say who is calling. A1-04b implements them. */
import type { RequestId, TenantContext, UserId } from '@aibos/contracts';

/** What a resolver may look at: no framework type, and never the body. */
export interface SessionRequest {
  readonly requestId: RequestId;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

/** A signed-in person. No tenant: that is resolved separately, on every request. */
export interface ResolvedSession {
  readonly userId: UserId;
  readonly sessionId: string;
}

export interface SessionResolver {
  /** `null` when there is no valid session. */
  resolve(request: SessionRequest): Promise<ResolvedSession | null>;
}

export interface TenantContextResolver {
  /**
   * The context of the person's active tenant, from a membership just verified in the database and
   * made by `issueTenantContext`, with the request id given here; `null` when there is none.
   */
  resolve(
    session: ResolvedSession & { readonly requestId: RequestId },
  ): Promise<TenantContext | null>;
}
