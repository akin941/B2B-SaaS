/** Synthetic answers of the API, and an API whose answers a test releases one by one. */
import { MembershipId, UserId, type SessionView, type TenantView } from '@aibos/contracts';
import type { Api } from '../src/api/endpoints.ts';

export const FIRST = MembershipId.parse('01900000-0000-7000-8000-000000000001');
export const SECOND = MembershipId.parse('01900000-0000-7000-8000-000000000002');
export const REQUEST_ID = '01900000-0000-7000-8000-00000000000f';

export const view = (active: MembershipId | null, memberships = 2): SessionView => ({
  person: {
    id: UserId.parse('01900000-0000-7000-8000-0000000000aa'),
    displayName: 'Işıl Örnek',
    email: 'isil@example.org',
  },
  memberships: [
    { id: FIRST, tenant: { name: 'Birinci Alan', slug: 'first' } },
    { id: SECOND, tenant: { name: 'İkinci Alan', slug: 'second' } },
  ].slice(0, memberships),
  activeMembershipId: active,
});

export const tenant = (slug: 'first' | 'second'): TenantView => ({
  name: slug === 'first' ? 'Birinci Alan' : 'İkinci Alan',
  slug,
  locale: 'tr',
});

interface Call {
  readonly name: keyof Api;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** Every call waits until the test answers it, so the order of the answers is the test's. */
export function controlledApi(): {
  readonly api: Api;
  readonly calls: Call[];
  readonly take: (name: keyof Api) => Call;
} {
  const calls: Call[] = [];
  const call =
    <T>(name: keyof Api) =>
    (): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        calls.push({ name, resolve: resolve as Call['resolve'], reject });
      });
  return {
    calls,
    take: (name) => {
      const at = calls.findIndex((waiting) => waiting.name === name);
      const [found] = at < 0 ? [] : calls.splice(at, 1);
      if (!found) throw new Error(`no call of ${name} is waiting`);
      return found;
    },
    api: {
      readSession: call('readSession'),
      signIn: call('signIn'),
      signOut: call('signOut'),
      selectTenant: call('selectTenant'),
      readTenant: call('readTenant'),
    },
  };
}
