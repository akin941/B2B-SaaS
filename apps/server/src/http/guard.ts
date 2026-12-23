/**
 * Who may run a route: session, then tenant, then policy. Whatever a port does other than answer
 * well and positively is a refusal.
 */
import { AppError, TenantContext, UserId, type ErrorCode } from '@aibos/contracts';
import type { PolicyPort } from '@aibos/authz';
import type {
  ResolvedSession,
  SessionRequest,
  SessionResolver,
  TenantContextResolver,
} from '@aibos/identity';
import type { RouteDefinition } from '@aibos/registry';
import { z } from 'zod';
import { isRetryable } from './errors.ts';
import { errorFields, type Log } from '../logging.ts';

export interface GuardPorts {
  readonly sessions: SessionResolver;
  readonly tenants: TenantContextResolver;
  readonly policy: PolicyPort;
}

/** A refusal of somebody who has a tenant context: the server records it in that tenant's audit. */
export class Denial extends AppError {
  readonly ctx: TenantContext;
  readonly permission: string;

  constructor(ctx: TenantContext, permission: string) {
    super('FORBIDDEN');
    this.ctx = ctx;
    this.permission = permission;
  }
}

export type Grant =
  | { readonly kind: 'public' }
  | { readonly kind: 'session'; readonly session: ResolvedSession }
  | { readonly kind: 'tenant'; readonly ctx: TenantContext };

const Session: z.ZodType<ResolvedSession> = z.object({
  userId: UserId,
  sessionId: z.string().min(1),
});
const Decision = z.object({ allowed: z.boolean(), reason: z.string() });

export async function authorize(
  route: RouteDefinition,
  request: SessionRequest,
  ports: GuardPorts,
  log: Log,
): Promise<Grant> {
  const { access, id } = route;
  if (access.kind === 'public') return { kind: 'public' };
  const { requestId } = request;

  /** A port that fails refuses, unless the database asks to try again: that refuses as well. */
  const ask = async <T>(port: string, refusal: ErrorCode, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (isRetryable(error)) throw error;
      log({ event: 'port-failed', port, route: id, requestId, ...errorFields(error) });
      throw new AppError(refusal);
    }
  };

  const session = await ask('session', 'UNAUTHENTICATED', async () => {
    const answer = await ports.sessions.resolve(request);
    return answer === null ? null : Session.parse(answer);
  });
  if (session === null) throw new AppError('UNAUTHENTICATED');
  if (access.kind === 'session') return { kind: 'session', session };

  const ctx = await ask('tenant', 'FORBIDDEN', async () => {
    const answer = await ports.tenants.resolve({ ...session, requestId });
    if (answer === null) return null;
    const { actor, requestId: of } = TenantContext.parse(answer);
    // Over HTTP it is the signed-in person who acts, in this very request.
    if (of !== requestId || actor.type !== 'human' || actor.userId !== session.userId) {
      throw new TypeError('the tenant context is not of this person and request');
    }
    // The object itself: the database accepts no copy of it.
    return answer;
  });
  if (ctx === null) throw new AppError('FORBIDDEN');

  const { permission } = access;
  let allowed: boolean;
  try {
    allowed = await ask('policy', 'FORBIDDEN', async () => {
      return Decision.parse(await ports.policy.authorize({ ctx, permission })).allowed;
    });
  } catch (error) {
    // A policy that fails refuses as well; one that asks for a retry has not refused.
    if (error instanceof AppError) throw new Denial(ctx, permission);
    throw error;
  }
  if (!allowed) throw new Denial(ctx, permission);
  return { kind: 'tenant', ctx };
}
