import { MAX_PERMISSION_CHARS, newId, TenantContext } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import { createInterimPolicy, isPermissionKey, type PermissionKey } from './index.ts';

const context = (actor: object) =>
  TenantContext.parse({ tenantId: newId(), requestId: newId(), actor });
const person = () => ({ userId: newId(), membershipId: newId() });
const human = () => context({ type: 'human', ...person() });

const policy = createInterimPolicy({ memberPermissions: ['organization.tree.read'] });

describe('the interim policy', () => {
  it('allows a listed permission to a person', async () => {
    const decision = await policy.authorize({ ctx: human(), permission: 'organization.tree.read' });
    expect(decision.allowed).toBe(true);
  });

  it.each<PermissionKey>([
    'organization.tree.write',
    'organization.unit.read',
    'organization.tree.rea',
  ])('denies the unlisted permission %s', async (permission) => {
    expect((await policy.authorize({ ctx: human(), permission })).allowed).toBe(false);
  });

  it.each([
    ['an agent', { type: 'agent', serviceIdentityId: newId() }],
    ['an agent for a person', { type: 'agent', serviceIdentityId: newId(), onBehalfOf: person() }],
    ['the system', { type: 'system', name: 'tenant-provisioning' }],
  ])('denies %s a permission that a person has', async (_, actor) => {
    const request = { ctx: context(actor), permission: 'organization.tree.read' } as const;
    expect((await policy.authorize(request)).allowed).toBe(false);
  });

  it('denies everything when nothing is listed', async () => {
    const empty = createInterimPolicy({ memberPermissions: [] });
    const request = { ctx: human(), permission: 'organization.tree.read' } as const;
    expect((await empty.authorize(request)).allowed).toBe(false);
  });

  it.each([
    'organization.tree.write',
    'organization.tree.create',
    'organization.tree.delete',
    'organization.tree.readwrite',
    'organization.read',
    'a.b.c.read',
    '*.*.read',
  ])('cannot be built with %s', (permission) => {
    expect(() => createInterimPolicy({ memberPermissions: [permission as PermissionKey] })).toThrow(
      'read permissions only',
    );
  });

  it('keeps its own copy of the list', async () => {
    const list: PermissionKey[] = [];
    const own = createInterimPolicy({ memberPermissions: list });
    list.push('organization.tree.write');
    const request = { ctx: human(), permission: 'organization.tree.write' } as const;
    expect((await own.authorize(request)).allowed).toBe(false);
  });
});

describe('a permission key', () => {
  it.each(['organization.tree.read', 'a.document_request.create2'])('may be %s', (value) => {
    expect(isPermissionKey(value)).toBe(true);
  });

  it.each(['', 'a.b', 'a.b.c.d', 'A.b.c', 'a..c', 'a.b.c ', 'a.b.*', 7, undefined])(
    'may not be %j',
    (value) => {
      expect(isPermissionKey(value)).toBe(false);
    },
  );
});

describe('the length of a permission key', () => {
  const ofLength = (length: number) => `a.b.${'c'.repeat(length - 4)}`;

  it('is at most what the audit records as the reason of a denial', () => {
    expect(isPermissionKey(ofLength(MAX_PERMISSION_CHARS))).toBe(true);
    expect(isPermissionKey(ofLength(MAX_PERMISSION_CHARS + 1))).toBe(false);
  });
});
