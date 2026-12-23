/** The one place a request is allowed or denied. The policy engine (A2-03) implements it. */
import type { TenantContext } from '@aibos/contracts';
import type { PermissionKey } from './permission.ts';

export interface PolicyResource {
  readonly type: string;
  readonly id: string;
}

export interface PolicyRequest {
  readonly ctx: TenantContext;
  readonly permission: PermissionKey;
  readonly resource?: PolicyResource;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly reason: string;
}

/** A tenant route, as far as a policy may judge it before any request. */
export interface ServedRoute {
  readonly id: string;
  readonly method: string;
  readonly permission: PermissionKey;
}

export interface PolicyPort {
  /**
   * Called for every tenant route before the server starts. Required while the interim policy
   * exists: a wrapper that left it out would drop that policy's refusal of write routes.
   * @throws when this policy cannot protect the route
   */
  assertServes(route: ServedRoute): void;
  /** Anything but a well-formed decision with `allowed: true` denies, a rejection included. */
  authorize(request: PolicyRequest): Promise<PolicyDecision>;
}
