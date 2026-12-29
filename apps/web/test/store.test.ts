/** Which answer may still change the state, with the order of the answers in the test's hand. */
import { describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '../src/api/client.ts';
import { createStore, type State } from '../src/state/store.ts';
import { controlledApi, FIRST, REQUEST_ID, SECOND, tenant, view } from './support.ts';

const refusal = (code: string, status: number) =>
  new ApiError({ code, status, requestId: REQUEST_ID });

/** Lets what waits on an answer run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function signedIn() {
  const controlled = controlledApi();
  const changed = vi.fn();
  const store = createStore(controlled.api, { changed });
  const loading = store.load();
  controlled.take('readSession').resolve(view(FIRST));
  await loading;
  return { ...controlled, store, changed };
}

const tenantName = (state: State) =>
  state.tenant.kind === 'ready' ? state.tenant.tenant.name : state.tenant.kind;

describe('a change of tenant', () => {
  it('drops the answer about the tenant of before that arrives late', async () => {
    const { store, take } = await signedIn();
    void store.loadTenant();
    const late = take('readTenant');
    const switching = store.selectTenant(SECOND);
    take('selectTenant').resolve(view(SECOND));
    await switching;
    expect(store.get().tenant.kind).toBe('idle');
    void store.loadTenant();
    take('readTenant').resolve(tenant('second'));
    await settle();
    late.resolve(tenant('first'));
    await settle();
    expect(tenantName(store.get())).toBe('İkinci Alan');
  });

  it('drops it also while the change is not answered yet', async () => {
    const { store, take } = await signedIn();
    void store.loadTenant();
    const late = take('readTenant');
    void store.selectTenant(SECOND);
    late.resolve(tenant('first'));
    await settle();
    expect(store.get().tenant.kind).toBe('idle');
  });

  it('throws away what was loaded and counts a new epoch', async () => {
    const { store, take, changed } = await signedIn();
    void store.loadTenant();
    take('readTenant').resolve(tenant('first'));
    await settle();
    const before = store.get().session;
    const switching = store.selectTenant(SECOND);
    take('selectTenant').resolve(view(SECOND));
    await switching;
    const after = store.get().session;
    expect(store.get().tenant.kind).toBe('idle');
    expect(before.kind === 'signed-in' && after.kind === 'signed-in').toBe(true);
    expect(after.kind === 'signed-in' && after.epoch).toBeGreaterThan(
      before.kind === 'signed-in' ? before.epoch : Number.NaN,
    );
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('keeps only the newer of two loads', async () => {
    const { store, take } = await signedIn();
    void store.loadTenant();
    const older = take('readTenant');
    void store.loadTenant();
    take('readTenant').resolve(tenant('first'));
    await settle();
    older.reject(refusal('INTERNAL', 500));
    await settle();
    expect(tenantName(store.get())).toBe('Birinci Alan');
  });

  it('accepts no second change while one is under way', async () => {
    const { store, calls } = await signedIn();
    void store.selectTenant(SECOND);
    await store.signOut();
    expect(await store.selectTenant(FIRST)).toBe(false);
    expect(calls.map(({ name }) => name)).toEqual(['selectTenant']);
  });

  it('says why where it is refused, and asks for the list again without repeating it', async () => {
    const { store, take, calls } = await signedIn();
    const switching = store.selectTenant(SECOND);
    take('selectTenant').reject(refusal('NOT_FOUND', 404));
    await settle();
    take('readSession').resolve(view(FIRST, 1));
    expect(await switching).toBe(false);
    expect(store.get().failure).toMatchObject({ kind: 'server', code: 'NOT_FOUND' });
    expect(calls.map(({ name }) => name)).toEqual(['readTenant']);
  });

  it('that fails leaves no page loading for ever, though the screen asked meanwhile', async () => {
    const { store, take } = await signedIn();
    const switching = store.selectTenant(SECOND);
    // The person left the switcher: the start page asks for its data while the change is open.
    void store.loadTenant();
    take('selectTenant').reject(new NetworkError('offline'));
    await settle();
    take('readSession').resolve(view(FIRST));
    await switching;
    take('readTenant').resolve(tenant('first'));
    await settle();
    expect(tenantName(store.get())).toBe('Birinci Alan');
    // The load that repairs the page does not take the notice of the failure with it.
    expect(store.get().failure).toEqual({ kind: 'network' });
  });
});

describe('a notice of a failure', () => {
  async function failed() {
    const signed = await signedIn();
    const leaving = signed.store.signOut();
    signed.take('signOut').reject(new NetworkError('offline'));
    await leaving;
    expect(signed.store.get().failure).toEqual({ kind: 'network' });
    return signed;
  }

  it('goes with the next successful answer about the session', async () => {
    const { store, take } = await failed();
    void store.revalidate();
    take('readSession').resolve(view(FIRST));
    await settle();
    expect(store.get().failure).toBeNull();
  });

  it('goes with the next successful answer about the tenant', async () => {
    const { store, take } = await failed();
    void store.loadTenant();
    take('readTenant').resolve(tenant('first'));
    await settle();
    expect(store.get().failure).toBeNull();
  });

  it('stays where the next question gets no answer', async () => {
    const { store, take } = await failed();
    void store.revalidate();
    take('readSession').reject(new NetworkError('offline'));
    await settle();
    expect(store.get().failure).toEqual({ kind: 'network' });
  });
});

describe('a late answer about the session', () => {
  it('brings nobody back after a 401 of another call ended the session', async () => {
    const { store, take } = await signedIn();
    void store.revalidate();
    const late = take('readSession');
    void store.loadTenant();
    take('readTenant').reject(refusal('UNAUTHENTICATED', 401));
    await settle();
    late.resolve(view(FIRST));
    await settle();
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'expired' });
  });

  it('is dropped where a newer question was answered first', async () => {
    const { store, take } = await signedIn();
    void store.revalidate();
    const older = take('readSession');
    void store.revalidate();
    take('readSession').resolve(view(SECOND));
    await settle();
    older.resolve(view(FIRST));
    await settle();
    const { session } = store.get();
    expect(session.kind === 'signed-in' && session.view.activeMembershipId).toBe(SECOND);
  });
});

describe('the end of a session', () => {
  it('drops everything after a sign-out, late answers included', async () => {
    const { store, take, changed } = await signedIn();
    void store.loadTenant();
    const late = take('readTenant');
    const leaving = store.signOut();
    take('signOut').resolve({ signedOut: true });
    await leaving;
    late.resolve(tenant('first'));
    await settle();
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'left' });
    expect(store.get().tenant.kind).toBe('idle');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('ends at a 401 of any call', async () => {
    for (const act of ['loadTenant', 'revalidate', 'selectTenant'] as const) {
      const { store, calls } = await signedIn();
      void (act === 'selectTenant' ? store.selectTenant(SECOND) : store[act]());
      calls[0]?.reject(refusal('UNAUTHENTICATED', 401));
      await settle();
      expect(store.get().session, act).toEqual({ kind: 'anonymous', why: 'expired' });
    }
  });

  it('counts a 401 of the sign-out as signed out', async () => {
    const { store, take } = await signedIn();
    const leaving = store.signOut();
    take('signOut').reject(refusal('UNAUTHENTICATED', 401));
    await leaving;
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'left' });
  });

  it('stays signed in where the server did not confirm the sign-out', async () => {
    const { store, take, calls } = await signedIn();
    const leaving = store.signOut();
    take('signOut').reject(new NetworkError('offline'));
    await leaving;
    expect(store.get().session.kind).toBe('signed-in');
    expect(store.get().failure).toEqual({ kind: 'network' });
    expect(calls).toEqual([]);
  });

  it('keeps a refused sign-in on the sign-in page', async () => {
    const { api, take } = controlledApi();
    const store = createStore(api, {
      initial: {
        session: { kind: 'anonymous', why: 'none' },
        tenant: { kind: 'idle' },
        pending: null,
        failure: null,
      },
    });
    const trying = store.signIn('isil@example.org', 'x'.repeat(12));
    take('signIn').reject(refusal('UNAUTHENTICATED', 401));
    expect(await trying).toBe(false);
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'none' });
    expect(store.get().pending).toBeNull();
  });
});

describe('another tab', () => {
  it('that changed the tenant is noticed at the next answer, which is not shown', async () => {
    const { store, take } = await signedIn();
    const shown: string[] = [];
    store.subscribe(() => shown.push(tenantName(store.get())));
    void store.loadTenant();
    // The server answers for the tenant that the other tab chose.
    take('readTenant').resolve(tenant('second'));
    await settle();
    take('readSession').resolve(view(SECOND));
    await settle();
    expect(shown).not.toContain('İkinci Alan');
    expect(store.get().tenant.kind).toBe('idle');
    const { session } = store.get();
    expect(session.kind === 'signed-in' && session.view.activeMembershipId).toBe(SECOND);
  });

  it('does not loop where the session and the tenant keep disagreeing', async () => {
    const { store, take, calls } = await signedIn();
    void store.loadTenant();
    take('readTenant').resolve(tenant('second'));
    await settle();
    take('readSession').resolve(view(FIRST));
    await settle();
    expect(store.get().tenant).toEqual({ kind: 'failed', failure: { kind: 'schema' } });
    expect(calls).toEqual([]);
  });

  it('that signed out is noticed when this tab asks again', async () => {
    const { store, take } = await signedIn();
    void store.revalidate();
    take('readSession').reject(refusal('UNAUTHENTICATED', 401));
    await settle();
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'expired' });
  });

  it('changes nothing where the question gets no answer', async () => {
    const { store, take } = await signedIn();
    void store.revalidate();
    take('readSession').reject(new NetworkError('offline'));
    await settle();
    expect(store.get().session.kind).toBe('signed-in');
  });
});

describe('the first load', () => {
  it('sends one request for a second press of the retry, and keeps the screen meanwhile', async () => {
    const { api, take, calls } = controlledApi();
    const store = createStore(api);
    const first = store.load();
    take('readSession').reject(new NetworkError('offline'));
    await first;
    void store.load();
    void store.load();
    expect(calls).toHaveLength(1);
    expect(store.get().session).toMatchObject({ kind: 'unreachable', trying: true });
    take('readSession').reject(new NetworkError('offline'));
    await settle();
    expect(store.get().session).toMatchObject({ kind: 'unreachable', trying: false });
  });

  it('tells no server apart from no session', async () => {
    const { api, take } = controlledApi();
    const store = createStore(api);
    const first = store.load();
    take('readSession').reject(new NetworkError('offline'));
    await first;
    expect(store.get().session).toEqual({
      kind: 'unreachable',
      failure: { kind: 'network' },
      trying: false,
    });
    const second = store.load();
    take('readSession').reject(refusal('UNAUTHENTICATED', 401));
    await second;
    expect(store.get().session).toEqual({ kind: 'anonymous', why: 'none' });
  });
});
