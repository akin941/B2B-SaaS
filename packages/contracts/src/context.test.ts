import { describe, expect, it } from 'vitest';
import {
  Actor,
  AppError,
  ErrorBody,
  ErrorCode,
  MembershipId,
  newId,
  RequestId,
  ServiceIdentityId,
  TenantContext,
  TenantId,
  UserId,
} from './index.ts';

const human = () => ({ type: 'human', userId: newId(), membershipId: newId() });
const context = (change: object = {}) => ({
  tenantId: newId(),
  actor: human(),
  requestId: newId(),
  ...change,
});

describe('ids', () => {
  it('newId gives different UUIDs of version 7 that carry the time', () => {
    const before = Date.now();
    const ids = Array.from({ length: 1000 }, newId);
    const after = Date.now();
    expect(new Set(ids).size).toBe(1000);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      const time = Number.parseInt(id.slice(0, 13).replace('-', ''), 16);
      expect(time).toBeGreaterThanOrEqual(before);
      expect(time).toBeLessThanOrEqual(after);
    }
  });

  it.each(Object.entries({ TenantId, UserId, MembershipId, ServiceIdentityId, RequestId }))(
    '%s takes the canonical spelling only',
    (_, schema) => {
      const id = newId();
      expect(schema.parse(id)).toBe(id);
      const wrong = [id.toUpperCase(), `{${id}}`, id.replaceAll('-', ''), ` ${id}`, `${id}\n`];
      for (const value of [...wrong, '', 'not-a-uuid', 7, null, undefined, [id]]) {
        expect(schema.safeParse(value).success, String(value)).toBe(false);
      }
    },
  );
});

describe('the tenant context', () => {
  it.each([
    ['human', human()],
    ['agent', { type: 'agent', serviceIdentityId: newId() }],
    [
      'agent on behalf of a person',
      {
        type: 'agent',
        serviceIdentityId: newId(),
        onBehalfOf: { userId: newId(), membershipId: newId() },
      },
    ],
    ['system', { type: 'system', name: 'tenant-provisioning' }],
  ])('accepts the actor: %s', (_, actor) => {
    expect(TenantContext.parse(context({ actor }))).toMatchObject({ actor });
  });

  it.each<[string, object]>([
    ['no tenant', { tenantId: undefined }],
    ['no actor', { actor: undefined }],
    ['no request id', { requestId: undefined }],
    ['a role', { role: 'admin' }],
    ['permissions on the actor', { actor: { ...human(), permissions: ['*'] } }],
    ['the later actor type support', { actor: { ...human(), type: 'support' } }],
    ['a human without membership', { actor: { type: 'human', userId: newId() } }],
    ['an empty system name', { actor: { type: 'system', name: '' } }],
    ['free text as a system name', { actor: { type: 'system', name: 'A b' } }],
    [
      'an undefined on-behalf-of',
      { actor: { type: 'agent', serviceIdentityId: newId(), onBehalfOf: undefined } },
    ],
  ])('refuses %s', (_, change) => {
    expect(TenantContext.safeParse(context(change)).success).toBe(false);
  });

  it('gives each id a type of its own', () => {
    const tenantId = TenantId.parse(newId());
    const membershipId = MembershipId.parse(newId());
    // @ts-expect-error a tenant id is not a user id
    const actor: Actor = { type: 'human', userId: tenantId, membershipId };
    expect(Actor.safeParse(actor).success).toBe(true);
  });
});

describe('AppError', () => {
  it('has a closed list of codes', () => {
    expect(ErrorCode.options).toEqual([
      'VALIDATION_FAILED',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT',
      'VERSION_CONFLICT',
      'IDEMPOTENCY_MISMATCH',
      'RATE_LIMITED',
      'UNAVAILABLE',
      'INTERNAL',
    ]);
  });

  it('carries the code and the parameters, and no other text', () => {
    const error = new AppError('CONFLICT', { field: 'code' });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: 'CONFLICT', params: { field: 'code' } });
    expect(error.message).toBe('CONFLICT');
    expect(new AppError('NOT_FOUND').params).toBeUndefined();
  });
});

describe('the error body', () => {
  const body = { error: { code: 'NOT_FOUND', requestId: newId() } };

  it('has a code, a request id and optional parameters', () => {
    expect(ErrorBody.parse(body)).toEqual(body);
    const withParams = { error: { ...body.error, params: { fields: 'body.name' } } };
    expect(ErrorBody.parse(withParams)).toEqual(withParams);
  });

  it.each<[string, object]>([
    ['a message', { error: { ...body.error, message: 'text' } }],
    ['a stack beside the error', { ...body, stack: 'at x' }],
    ['an unknown code', { error: { ...body.error, code: 'BOOM' } }],
  ])('refuses %s', (_, value) => {
    expect(ErrorBody.safeParse(value).success).toBe(false);
  });
});
