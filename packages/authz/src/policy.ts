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

export interface PolicyPort {
  /** Anything but a well-formed decision with `allowed: true` denies, a rejection included. */
  authorize(request: PolicyRequest): Promise<PolicyDecision>;
}
