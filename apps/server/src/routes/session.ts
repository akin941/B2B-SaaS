/** Signing in and out, and the tenant to work in. What they do is in packages/identity. */
import {
  ActiveTenantBody,
  AppError,
  SessionView,
  SignedOut,
  SignInBody,
  TenantView,
} from '@aibos/contracts';
import type { Sessions, SessionView as View } from '@aibos/identity';
import { getCurrentTenant } from '@aibos/platform';
import { defineRoute, type RouteDefinition } from '@aibos/registry';

const toView = ({ person, memberships, activeMembershipId }: View): SessionView => ({
  person: { id: person.id, displayName: person.displayName, email: person.email },
  memberships: memberships.map(({ membershipId, name, slug }) => ({
    id: membershipId,
    tenant: { name, slug },
  })),
  activeMembershipId,
});

export const sessionRoutes = (sessions: Sessions): readonly RouteDefinition[] => [
  defineRoute({
    id: 'session.create',
    method: 'POST',
    path: '/api/v1/session',
    access: { kind: 'public', reason: 'signing in: nobody has a session before it' },
    body: SignInBody,
    response: SessionView,
    cookies: ['session'],
    clientAddress: true,
    handler: async ({ input, cookies, clientAddress: clientIp, requestId }) => {
      const signedIn = await sessions.signIn(input.body, { requestId, clientIp });
      // No reason, for whoever is asking.
      if (!signedIn) throw new AppError('UNAUTHENTICATED');
      cookies.set(signedIn.setCookies, signedIn.takeBack);
      return toView(signedIn.view);
    },
  }),
  defineRoute({
    id: 'session.delete',
    method: 'DELETE',
    path: '/api/v1/session',
    access: { kind: 'session' },
    response: SignedOut,
    cookies: ['session'],
    // Whoever shares a stolen cookie could otherwise use the count up, again and again.
    endsSession: { reason: 'nobody may be kept from ending a session' },
    headers: ['cookie'],
    clientAddress: true,
    handler: async ({ session, headers, cookies, clientAddress: clientIp, requestId }) => {
      cookies.clear(await sessions.signOut(session, headers.cookie, { requestId, clientIp }));
      return { signedOut: true as const };
    },
  }),
  defineRoute({
    id: 'session.read',
    method: 'GET',
    path: '/api/v1/session',
    access: { kind: 'session' },
    response: SessionView,
    handler: async ({ session }) => toView(await sessions.view(session)),
  }),
  defineRoute({
    id: 'session.tenant.select',
    method: 'PUT',
    path: '/api/v1/session/active-tenant',
    access: { kind: 'session' },
    body: ActiveTenantBody,
    resourceIds: [{ in: 'body', field: 'membershipId' }],
    response: SessionView,
    clientAddress: true,
    handler: async ({ session, input, clientAddress: clientIp, requestId }) => {
      const { membershipId } = input.body;
      return toView(await sessions.selectTenant(session, membershipId, { requestId, clientIp }));
    },
  }),
  defineRoute({
    id: 'tenant.read',
    method: 'GET',
    path: '/api/v1/tenant',
    access: { kind: 'tenant', permission: 'platform.tenant.read' },
    response: TenantView,
    handler: async ({ ctx, db }) => {
      const { name, slug, locale } = await db.withTenantTx(ctx, getCurrentTenant);
      return { name, slug, locale };
    },
  }),
];
