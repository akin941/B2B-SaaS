/** The session routes of the server, typed by `@aibos/contracts`. */
import {
  SessionView,
  SignedOut,
  TenantView,
  type ActiveTenantBody,
  type SignInBody,
} from '@aibos/contracts';
import type { Send } from './client.ts';

export interface Api {
  readonly readSession: () => Promise<SessionView>;
  readonly signIn: (body: SignInBody) => Promise<SessionView>;
  readonly signOut: () => Promise<unknown>;
  readonly selectTenant: (body: ActiveTenantBody) => Promise<SessionView>;
  readonly readTenant: () => Promise<TenantView>;
}

export const createApi = (send: Send): Api => ({
  readSession: () => send({ method: 'GET', path: '/session', response: SessionView }),
  signIn: (body) => send({ method: 'POST', path: '/session', body, response: SessionView }),
  signOut: () => send({ method: 'DELETE', path: '/session', response: SignedOut }),
  selectTenant: (body) =>
    send({ method: 'PUT', path: '/session/active-tenant', body, response: SessionView }),
  readTenant: () => send({ method: 'GET', path: '/tenant', response: TenantView }),
});
