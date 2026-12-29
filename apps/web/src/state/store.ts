/**
 * Who is signed in, where they work, and what was loaded for that. Plain functions, no React.
 *
 * Every request belongs to the state that sent it: it takes a ticket, and an answer whose ticket is
 * no longer the newest is dropped. So an answer that arrives after a change of tenant, a sign-out or
 * a newer request changes nothing. Nothing here is written to storage.
 */
import type { MembershipId, SessionView, TenantView } from '@aibos/contracts';
import { ApiError, NetworkError } from '../api/client.ts';
import type { Api } from '../api/endpoints.ts';

export type Failure =
  | { readonly kind: 'network' }
  /** An answer that this build cannot read. */
  | { readonly kind: 'schema' }
  | {
      readonly kind: 'server';
      readonly code: string;
      readonly requestId: string;
      readonly retryAfterSeconds?: number | undefined;
    };

export function failureOf(error: unknown): Failure {
  if (error instanceof ApiError) {
    const { code, requestId, retryAfterSeconds } = error;
    return { kind: 'server', code, requestId, retryAfterSeconds };
  }
  return { kind: error instanceof NetworkError ? 'network' : 'schema' };
}

const is = (failure: Failure, ...codes: string[]): boolean =>
  failure.kind === 'server' && codes.includes(failure.code);

export type Session =
  | { readonly kind: 'loading' }
  /** `trying`: asked again, not answered yet. */
  | { readonly kind: 'unreachable'; readonly failure: Failure; readonly trying: boolean }
  /** `left`: the person signed out here; `expired`: the server no longer knows the session. */
  | { readonly kind: 'anonymous'; readonly why: 'none' | 'left' | 'expired' }
  /** `epoch` changes with the person or the tenant: what was shown before is thrown away. */
  | { readonly kind: 'signed-in'; readonly view: SessionView; readonly epoch: number };

export type Tenant =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly tenant: TenantView }
  | { readonly kind: 'failed'; readonly failure: Failure };

export interface State {
  readonly session: Session;
  readonly tenant: Tenant;
  /** The one change that is under way. No other is accepted until it is answered. */
  readonly pending: 'sign-in' | 'sign-out' | 'select' | null;
  /** Why the last change failed. Gone with the next successful answer or navigation. */
  readonly failure: Failure | null;
}

export const INITIAL: State = {
  session: { kind: 'loading' },
  tenant: { kind: 'idle' },
  pending: null,
  failure: null,
};

export const activeMembership = (view: SessionView) =>
  view.memberships.find(({ id }) => id === view.activeMembershipId);

const sameWorkplace = (a: SessionView, b: SessionView): boolean =>
  a.person.id === b.person.id && a.activeMembershipId === b.activeMembershipId;

/** How a question ended: `dropped` where it was not asked or a newer one took its place. */
export type Asked = 'answered' | 'dropped' | Failure;

export interface Store {
  readonly get: () => State;
  readonly subscribe: (listener: () => void) => () => void;
  /** At the start, and again where the first try found no server. */
  readonly load: () => Promise<void>;
  /** Asks who is signed in now: another tab may have changed it. */
  readonly revalidate: () => Promise<Asked>;
  readonly signIn: (email: string, password: string) => Promise<boolean>;
  readonly signOut: () => Promise<void>;
  readonly selectTenant: (membershipId: MembershipId) => Promise<boolean>;
  readonly loadTenant: () => Promise<void>;
  readonly clearFailure: () => void;
}

export function createStore(
  api: Api,
  options: {
    /** Called after a change that other tabs of the browser should hear of. */
    readonly changed?: () => void;
    readonly initial?: State;
  } = {},
): Store {
  let state = options.initial ?? INITIAL;
  const changed = options.changed ?? (() => undefined);
  const listeners = new Set<() => void>();
  let sessionTicket = 0;
  let tenantTicket = 0;
  let epoch = state.session.kind === 'signed-in' ? state.session.epoch : 0;

  const set = (part: Partial<State>): void => {
    state = { ...state, ...part };
    for (const listener of listeners) listener();
  };

  /** Ends everything local. Whatever is still on the way is dropped. */
  const leave = (why: 'none' | 'left' | 'expired'): void => {
    sessionTicket += 1;
    tenantTicket += 1;
    set({
      session: { kind: 'anonymous', why },
      tenant: { kind: 'idle' },
      pending: null,
      failure: null,
    });
  };

  const enter = (view: SessionView): void => {
    const { session } = state;
    if (session.kind === 'signed-in' && sameWorkplace(session.view, view)) {
      set({ session: { ...session, view } });
      return;
    }
    tenantTicket += 1;
    epoch += 1;
    set({ session: { kind: 'signed-in', view, epoch }, tenant: { kind: 'idle' } });
  };

  const load = async (): Promise<void> => {
    const { session } = state;
    if (session.kind === 'unreachable' && session.trying) return;
    const ticket = ++sessionTicket;
    // Asked again, the screen that says why stays, with its button, until there is an answer.
    set({
      session: session.kind === 'unreachable' ? { ...session, trying: true } : { kind: 'loading' },
    });
    try {
      const view = await api.readSession();
      if (ticket === sessionTicket) enter(view);
    } catch (error) {
      if (ticket !== sessionTicket) return;
      const failure = failureOf(error);
      if (is(failure, 'UNAUTHENTICATED')) leave('none');
      else set({ session: { kind: 'unreachable', failure, trying: false } });
    }
  };

  const ask = async (): Promise<Asked> => {
    // A change that is under way answers with the session itself.
    if (state.session.kind !== 'signed-in' || state.pending !== null) return 'dropped';
    const ticket = ++sessionTicket;
    try {
      const view = await api.readSession();
      if (ticket !== sessionTicket) return 'dropped';
      enter(view);
      return 'answered';
    } catch (error) {
      if (ticket !== sessionTicket) return 'dropped';
      const failure = failureOf(error);
      // Without an answer nothing is known, so nothing changes.
      if (is(failure, 'UNAUTHENTICATED')) leave('expired');
      return failure;
    }
  };

  const clearFailure = (): void => {
    if (state.failure) set({ failure: null });
  };

  const revalidate = async (): Promise<Asked> => {
    const asked = await ask();
    if (asked === 'answered') clearFailure();
    return asked;
  };

  /** `repairing`: the load that follows a failure leaves its notice where it is. */
  const fetchTenant = async (repairing: boolean): Promise<void> => {
    const { session } = state;
    if (session.kind !== 'signed-in' || state.pending === 'select') return;
    const expected = activeMembership(session.view);
    if (!expected) return;
    const ticket = ++tenantTicket;
    set({ tenant: { kind: 'loading' } });
    let failure: Failure;
    try {
      const tenant = await api.readTenant();
      if (ticket !== tenantTicket) return;
      if (tenant.slug === expected.tenant.slug) {
        set({ tenant: { kind: 'ready', tenant } });
        if (!repairing) clearFailure();
        return;
      }
      // Another tab changed the tenant. This answer is not shown under the name of the old one.
      failure = { kind: 'schema' };
    } catch (error) {
      if (ticket !== tenantTicket) return;
      failure = failureOf(error);
      if (is(failure, 'UNAUTHENTICATED')) {
        leave('expired');
        return;
      }
      if (!is(failure, 'FORBIDDEN', 'NOT_FOUND')) {
        set({ tenant: { kind: 'failed', failure } });
        return;
      }
    }
    await ask();
    // Unchanged session: the answer stands as a failure. Changed: the new tenant is loaded anew.
    if (ticket === tenantTicket) set({ tenant: { kind: 'failed', failure } });
  };

  const signIn = async (email: string, password: string): Promise<boolean> => {
    if (state.pending !== null) return false;
    const ticket = ++sessionTicket;
    set({ pending: 'sign-in', failure: null });
    try {
      const view = await api.signIn({ email, password });
      if (ticket !== sessionTicket) return false;
      set({ pending: null });
      enter(view);
      changed();
      return true;
    } catch (error) {
      if (ticket !== sessionTicket) return false;
      set({ pending: null, failure: failureOf(error) });
      return false;
    }
  };

  const signOut = async (): Promise<void> => {
    if (state.pending !== null) return;
    const ticket = ++sessionTicket;
    set({ pending: 'sign-out', failure: null });
    try {
      await api.signOut();
    } catch (error) {
      if (ticket !== sessionTicket) return;
      const failure = failureOf(error);
      // Where the server did not confirm it, the person is still signed in and is told so.
      if (!is(failure, 'UNAUTHENTICATED')) {
        set({ pending: null, failure });
        return;
      }
    }
    if (ticket !== sessionTicket) return;
    leave('left');
    changed();
  };

  const selectTenant = async (membershipId: MembershipId): Promise<boolean> => {
    if (state.pending !== null || state.session.kind !== 'signed-in') return false;
    const ticket = ++sessionTicket;
    // From here on an answer about the tenant of before is not wanted.
    tenantTicket += 1;
    set({ pending: 'select', failure: null, tenant: { kind: 'idle' } });
    try {
      const view = await api.selectTenant({ membershipId });
      if (ticket !== sessionTicket) return false;
      set({ pending: null });
      enter(view);
      changed();
      return true;
    } catch (error) {
      if (ticket !== sessionTicket) return false;
      const failure = failureOf(error);
      if (is(failure, 'UNAUTHENTICATED')) {
        leave('expired');
        return false;
      }
      set({ pending: null, failure });
      // The membership may be gone: the list is asked for again.
      await ask();
      // What was shown before the try was thrown away, and a screen that asked for it meanwhile
      // was turned down. It is loaded here, so that nothing waits for a load that never comes.
      if (state.tenant.kind === 'idle') void fetchTenant(true);
      return false;
    }
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    revalidate,
    signIn,
    signOut,
    selectTenant,
    loadTenant: () => fetchTenant(false),
    clearFailure,
  };
}
