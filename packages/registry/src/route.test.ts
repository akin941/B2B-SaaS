import { TenantId, UserId } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineRoute, isRouteDefinition } from './index.ts';

const nothing = z.strictObject({});
const base = () => ({
  id: 'sample.thing.read',
  method: 'GET' as const,
  path: '/api/v1/things',
  access: { kind: 'tenant', permission: 'sample.thing.read' } as const,
  response: nothing,
  handler: () => ({}),
});
/** As a caller without types would: whatever the change is. */
const define = (change: Record<string, unknown>) => defineRoute({ ...base(), ...change });

const withParam = (schema: z.ZodType, name: string, change: object = {}) => ({
  path: `/api/v1/things/:${name}`,
  params: z.strictObject({ [name]: schema }),
  resourceIds: [{ in: 'params', field: name }],
  ...change,
});

describe('a route that is declared', () => {
  it('is accepted, frozen and recognised', () => {
    const route = define({});
    expect(isRouteDefinition(route)).toBe(true);
    expect(Object.isFrozen(route)).toBe(true);
    expect(Object.isFrozen(route.access)).toBe(true);
    expect(route.resourceIds).toEqual([]);
  });

  it('is not recognised as a copy or a look-alike', () => {
    expect(isRouteDefinition({ ...define({}) })).toBe(false);
    expect(isRouteDefinition(base())).toBe(false);
    expect(isRouteDefinition(null)).toBe(false);
  });

  it('keeps its access when the given object changes later', () => {
    const access = { kind: 'tenant', permission: 'sample.thing.read' };
    const route = define({ access });
    access.kind = 'public';
    expect(route.access).toEqual({ kind: 'tenant', permission: 'sample.thing.read' });
  });

  it.each([
    [{ kind: 'public', reason: 'health' }],
    [{ kind: 'session' }],
    [{ kind: 'tenant', permission: 'sample.thing.write' }],
  ])('may have the access %j', (access) => {
    expect(define({ access }).access).toEqual(access);
  });

  it('may take inputs of every kind, with the record ids listed', () => {
    const route = define({
      method: 'POST',
      path: '/api/v1/things/:id/lines',
      params: z.strictObject({ id: z.uuid() }),
      query: z.strictObject({ limit: z.coerce.number().int().default(10) }),
      body: z.strictObject({
        lines: z.array(z.strictObject({ accountId: z.string(), note: z.string().optional() })),
        memberUserRef: z.string(),
      }),
      resourceIds: [
        { in: 'params', field: 'id' },
        { in: 'body', field: 'lines.accountId' },
      ],
    });
    expect(route.resourceIds).toHaveLength(2);
  });
});

describe('a route that handles the session cookie', () => {
  it('says so, and which headers and what of the client it reads', () => {
    const route = define({ cookies: ['session'], headers: ['cookie', 'if-match'] });
    expect([route.cookies, route.headers]).toEqual([['session'], ['cookie', 'if-match']]);
    expect(Object.isFrozen(route.cookies) && Object.isFrozen(route.headers)).toBe(true);
    expect(define({ clientAddress: true }).clientAddress).toBe(true);
  });

  it('is otherwise one that gets none of it', () => {
    const { cookies, headers, clientAddress } = define({});
    expect([cookies, headers, clientAddress]).toEqual([[], [], false]);
  });

  it('gives its handler exactly what it declared, for the compiler as well', () => {
    defineRoute({
      ...base(),
      cookies: ['session'],
      headers: ['cookie'],
      clientAddress: true,
      handler: ({ cookies, headers, clientAddress }) => {
        cookies.set([], () => Promise.resolve());
        expect([headers.cookie, clientAddress]).toEqual([]);
        // @ts-expect-error a header that was not declared
        expect(headers.referer).toBeUndefined();
        return {};
      },
    });
    defineRoute({
      ...base(),
      handler: (args) => {
        // @ts-expect-error no cookies without the word of the route
        expect(args.cookies).toBeUndefined();
        // @ts-expect-error no headers
        expect(args.headers).toBeUndefined();
        // @ts-expect-error no address
        expect(args.clientAddress).toBeUndefined();
        return {};
      },
    });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no cookie at all, but the word', { cookies: [] }, 'cookies'],
    ['another cookie', { cookies: ['theme'] }, 'cookies'],
    ['the cookie twice', { cookies: ['session', 'session'] }, 'cookies'],
    ['cookies that are no list', { cookies: 'session' }, 'cookies'],
    ['cookies: true', { cookies: true }, 'cookies'],
    ['the cookie header alone', { headers: ['cookie'] }, 'only for a route with cookies'],
    ['a header in capitals', { headers: ['If-Match'] }, 'lower case'],
    ['every header', { headers: ['*'] }, 'lower case'],
    ['a header twice', { headers: ['if-match', 'if-match'] }, 'different names'],
    ['headers that are no list', { headers: 'cookie' }, 'different names'],
    ['a forwarded address', { headers: ['x-forwarded-for'] }, 'clientAddress'],
    ['a forwarded address, new style', { headers: ['forwarded'] }, 'clientAddress'],
    ['the address of a proxy vendor', { headers: ['cf-connecting-ip'] }, 'clientAddress'],
    ['a tenant', { headers: ['x-tenant-id'] }, 'never come from the request'],
    ['a person', { headers: ['x-user'] }, 'never come from the request'],
    ['a token of its own', { headers: ['authorization'] }, 'who is calling'],
    ['an address that is "yes"', { clientAddress: 'yes' }, 'clientAddress'],
  ])('refuses %s', (_, change, message) => {
    expect(() => define(change)).toThrow(message);
  });
});

describe('the exemption of the route that ends a session', () => {
  const reason = 'a session that is to end must end';
  const ending = {
    ...{ method: 'DELETE', access: { kind: 'session' }, cookies: ['session'] },
    endsSession: { reason },
  };

  it('is kept with its reason, and there is none without the word', () => {
    const route = define(ending);
    expect(route.endsSession).toEqual({ reason });
    expect(Object.isFrozen(route.endsSession)).toBe(true);
    expect(define({ ...ending, endsSession: undefined })).not.toHaveProperty('endsSession');
  });

  it.each<[string, object]>([
    ...(['GET', 'POST', 'PUT', 'PATCH'] as const).map((method): [string, object] => [
      method,
      { method },
    ]),
    ['a route without the cookie', { cookies: undefined }],
    ['a public route', { access: { kind: 'public', reason: 'x' } }],
    ['a tenant route', { access: { kind: 'tenant', permission: 'sample.thing.read' } }],
  ])('is refused for %s', (_, change) => {
    expect(() => define({ ...ending, ...change })).toThrow('only for the DELETE');
  });

  it.each([true, 'because', {}, { reason: ' ' }, { reason: '\u200B' }, { reason: 'x', more: 1 }])(
    'is refused without a reason: %j',
    (endsSession) => {
      expect(() => define({ ...ending, endsSession })).toThrow('says why');
    },
  );
});

describe('defineRoute refuses', () => {
  it.each<[string, unknown]>([
    ['no access block', undefined],
    ['null', null],
    ['a string', 'public'],
    ['an unknown kind', { kind: 'anyone' }],
    ['public without a reason', { kind: 'public' }],
    ['an empty reason', { kind: 'public', reason: '' }],
    ['a blank reason', { kind: 'public', reason: '  ' }],
    ['public with a permission', { kind: 'public', reason: 'x', permission: 'a.b.read' }],
    ['session with a permission', { kind: 'session', permission: 'a.b.read' }],
    ['tenant without a permission', { kind: 'tenant' }],
    ['a permission of two parts', { kind: 'tenant', permission: 'a.read' }],
    ['a permission of four parts', { kind: 'tenant', permission: 'a.b.c.read' }],
    ['a wildcard permission', { kind: 'tenant', permission: 'a.b.*' }],
    ['a permission too long to audit', { kind: 'tenant', permission: `a.b.${'c'.repeat(97)}` }],
    ['an extra property', { kind: 'tenant', permission: 'a.b.read', optional: true }],
  ])('access: %s', (_, access) => {
    expect(() => define({ access })).toThrow('sample.thing.read');
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no response schema', { response: undefined }, 'response schema is missing'],
    ['a response that is no schema', { response: {} }, 'response schema is missing'],
    ['no handler', { handler: undefined }, 'handler'],
    ['a short id', { id: 'read' }, 'id'],
    ['an id too long to audit', { id: `a.${'b'.repeat(199)}` }, 'too long to audit'],
    ['HEAD', { method: 'HEAD' }, 'method'],
    ['a path outside /api/v1', { path: '/things' }, 'path'],
    ['a wildcard path', { path: '/api/v1/*' }, 'path'],
    ['an optional parameter', { path: '/api/v1/things/:name?' }, 'path'],
    ['a misspelled property', { resourceIDs: [] }, 'unknown properties'],
    ['a body on GET', { body: nothing }, 'no body'],
    ['a path parameter without a schema', { path: '/api/v1/things/:name' }, 'params'],
    [
      'a params schema without the parameter',
      { params: z.strictObject({ a: z.string() }) },
      'params',
    ],
    ['a params schema that is no object', { params: z.string() }, 'strictObject'],
    ['a loose body', { method: 'POST', body: z.object({ a: z.string() }) }, 'strictObject'],
    ['a loose query', { query: z.looseObject({}) }, 'strictObject'],
    [
      'a loose object deep in a body',
      { method: 'POST', body: z.strictObject({ a: z.array(z.object({})) }) },
      'strictObject',
    ],
    [
      'a record in a body',
      { method: 'POST', body: z.strictObject({ a: z.record(z.string(), z.string()) }) },
      '"record"',
    ],
    [
      'unknown in a body',
      { method: 'POST', body: z.strictObject({ a: z.unknown() }) },
      '"unknown"',
    ],
    ['a catch in a query', { query: z.strictObject({ a: z.string().catch('x') }) }, '"catch"'],
  ])('%s', (_, change, message) => {
    expect(() => define(change)).toThrow(message);
  });

  it.each<[string, z.ZodType]>([
    ['a stripping object', z.object({ a: z.string() })],
    ['a loose object', z.looseObject({})],
    ['a catch-all', z.strictObject({}).catchall(z.string())],
    ['a nested stripping object', z.strictObject({ a: z.strictObject({ b: z.object({}) }) })],
    ['a stripping object in an array', z.array(z.object({}))],
    ['a stripping object in a union', z.union([nothing, z.object({})])],
    ['a stripping object behind optional', z.strictObject({ a: z.object({}).optional() })],
    ['a stripping object behind lazy', z.lazy(() => z.object({}))],
    ['any', z.strictObject({ a: z.any() })],
    ['unknown', z.unknown()],
    ['a record', z.record(z.string(), z.string())],
    ['a custom check', z.custom()],
    ['an intersection', z.intersection(nothing, nothing)],
    ['a transform', z.strictObject({ a: z.string().transform((value) => value) })],
    ['a coercion', z.strictObject({ a: z.coerce.string() })],
    ['a default', z.strictObject({ a: z.string().default('x') })],
  ])('a response with %s', (_, response) => {
    expect(() => define({ response })).toThrow('response schema');
  });

  it('accepts a recursive strict response', () => {
    const node: z.ZodType = z.strictObject({
      name: z.string(),
      get children() {
        return z.array(node);
      },
    });
    expect(() => define({ response: node })).not.toThrow();
  });

  const caller = [
    'tenantId',
    'tenant_id',
    'TenantID',
    'actorId',
    'actor_id',
    'userId',
    'user_id',
    'tenantIds',
  ];
  it.each(caller)('the input %s, listed as a record id or not', (name) => {
    const fields = z.strictObject({ [name]: z.string() });
    const refused = 'never come from the request';
    const listed = (location: string) => [{ in: location, field: name }];
    expect(() => define({ query: fields, resourceIds: listed('query') })).toThrow(refused);
    expect(() => define({ method: 'POST', body: fields, resourceIds: listed('body') })).toThrow(
      refused,
    );
    expect(() => define(withParam(z.string(), name))).toThrow(refused);
    expect(() =>
      define({
        method: 'POST',
        body: z.strictObject({ deep: z.array(fields) }),
        resourceIds: [{ in: 'body', field: `deep.${name}` }],
      }),
    ).toThrow(refused);
  });

  it.each<[string, z.ZodType]>([
    ['id', z.string()],
    ['accountId', z.string()],
    ['account_id', z.string()],
    ['accountIds', z.array(z.string())],
    ['ids', z.array(z.string())],
    ['ref', z.uuid()],
    ['parent', TenantId.optional()],
    ['owners', z.array(UserId)],
  ])('an id-shaped input that is not listed: %s', (name, schema) => {
    const query = z.strictObject({ [name]: schema });
    expect(() => define({ query })).toThrow('looks like a record id');
    expect(() => define({ query, resourceIds: [{ in: 'query', field: name }] })).not.toThrow();
    expect(() => define(withParam(schema, name, { resourceIds: [] }))).toThrow('record id');
  });

  // Found by what it validates, wherever that sits: the name says nothing here.
  it.each<[string, z.ZodType]>([
    ['a union', z.union([z.uuid(), z.literal('')])],
    ['a discriminated union', z.strictObject({ kind: z.literal('a'), ref: z.uuid() })],
    ['a tuple', z.tuple([z.string(), z.uuid()])],
    ['the rest of a tuple', z.tuple([z.string()], z.uuid())],
    ['a lazy schema', z.lazy(() => z.uuid())],
    ['a transform', z.uuid().transform((value) => value.length)],
    ['the far side of a pipe', z.string().pipe(z.uuid())],
    ['an array item', z.array(z.uuid().optional())],
    ['a default', z.uuid().default('0190a8f0-7b3a-7c21-9d4e-5f6a7b8c9d0e')],
    ['a template literal', z.templateLiteral(['acc_', z.uuid()])],
    ['a pattern of its own', z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)],
  ])('a UUID in %s that is not listed', (_, schema) => {
    const query = z.strictObject({ value: schema });
    expect(() => define({ query })).toThrow('looks like a record id');
  });

  it('a record value, as every record', () => {
    const query = z.strictObject({ value: z.record(z.string(), z.uuid()) });
    expect(() => define({ query })).toThrow('"record"');
  });

  it('takes patterns that are no UUID for none', () => {
    const query = z.strictObject({
      code: z.string().regex(/^[a-z0-9-]+$/),
      hex: z.string().regex(/^[0-9a-f-]+$/),
      long: z.string().regex(/^.{36}$/),
    });
    expect(() => define({ query })).not.toThrow();
  });

  it('lets a UUID that is no record id be declared as one, with the reason', () => {
    const body = z.strictObject({ requestKey: z.uuid() });
    const ref = { in: 'body', field: 'requestKey' };
    const post = (change: object) => () => define({ method: 'POST', body, ...change });
    expect(post({})).toThrow('record id');
    const marked = post({ notRecordIds: [{ ...ref, reason: 'idempotency key' }] })();
    expect(marked.notRecordIds).toEqual([{ ...ref, reason: 'idempotency key' }]);
    expect(marked.resourceIds).toEqual([]);
    expect(post({ notRecordIds: [ref] })).toThrow('says why');
    // Blank, zero-width, invisible letters, punctuation alone: nothing a reviewer could read.
    for (const reason of [' ', '\u200B', '\u200B\u2060\uFEFF', '\u3164', '\u00AD ', '...']) {
      expect(post({ notRecordIds: [{ ...ref, reason }] }), JSON.stringify(reason)).toThrow(
        'says why',
      );
    }
    expect(post({ resourceIds: [ref], notRecordIds: [{ ...ref, reason: 'x' }] })).toThrow(
      'cannot be',
    );
    expect(post({ notRecordIds: [{ in: 'body', field: 'other', reason: 'x' }] })).toThrow(
      'not declared',
    );
  });

  it.each([
    'tenant',
    'actor',
    'user',
    'tenantUuid',
    'tenant_uuid',
    'tenantIdentifier',
    'actorRef',
    'onBehalfOf',
    'on_behalf_of',
    'Tenant-Key',
  ])('the caller under the name %s', (name) => {
    const query = z.strictObject({ [name]: z.string() });
    expect(() => define({ query })).toThrow('never come from the request');
    const nested = z.strictObject({ [name]: z.strictObject({ id: z.string() }) });
    expect(() =>
      define({
        method: 'POST',
        body: nested,
        resourceIds: [{ in: 'body', field: `${name}.id` }],
      }),
    ).toThrow('never come from the request');
  });

  it('keeps names that only contain such a word', () => {
    const query = z.strictObject({ userName: z.string(), tenantsPlan: z.string() });
    expect(() => define({ query })).not.toThrow();
  });

  it.each<[string, z.ZodType]>([
    ['an overwrite', z.strictObject({}).overwrite((value) => value)],
    ['a trim', z.strictObject({ a: z.string().trim() })],
    ['a refine', z.strictObject({ a: z.string() }).refine(() => true)],
    ['a superRefine', z.array(z.strictObject({})).superRefine(() => undefined)],
  ])('a response with %s', (_, response) => {
    expect(() => define({ response })).toThrow('could change');
  });

  it('a lazy response that changes is read once, as Zod reads it', () => {
    let reads = 0;
    const response = z.lazy(() => (reads++ === 0 ? z.strictObject({}) : z.looseObject({})));
    define({ response });
    expect(response.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('a resource id that names no input', () => {
    expect(() => define({ resourceIds: [{ in: 'query', field: 'id' }] })).toThrow('not declared');
    expect(() =>
      define(withParam(z.string(), 'id', { resourceIds: [{ in: 'body', field: 'id' }] })),
    ).toThrow('not declared');
  });
});

/** Not run: `typecheck` fails if one of these lines starts to compile. */
export function typeTests(): void {
  const seen = (value: unknown) => value;
  // @ts-expect-error a route without access does not compile
  defineRoute({
    id: 'a.b',
    method: 'GET',
    path: '/api/v1/a',
    response: nothing,
    handler: () => ({}),
  });

  defineRoute({
    ...base(),
    access: { kind: 'public', reason: 'x' },
    // @ts-expect-error a public route has no tenant context
    handler: ({ ctx }) => {
      seen(ctx);
      return {};
    },
  });
  defineRoute({
    ...base(),
    access: { kind: 'session' },
    // @ts-expect-error a session route has no database
    handler: ({ db }) => {
      seen(db);
      return {};
    },
  });
  defineRoute({
    ...base(),
    access: { kind: 'session' },
    handler: ({ session }) => {
      session.userId satisfies string;
      return {};
    },
  });
  defineRoute({
    ...base(),
    query: z.strictObject({ limit: z.coerce.number() }),
    response: z.strictObject({ total: z.number() }),
    handler: ({ ctx, db, input }) => {
      ctx.tenantId satisfies string;
      db satisfies object;
      // @ts-expect-error no body schema, no body
      input.body.name satisfies string;
      return { total: input.query.limit };
    },
  });
  defineRoute({
    ...base(),
    response: z.strictObject({ total: z.number() }),
    // @ts-expect-error the handler returns what the response schema says
    handler: () => ({ total: 'many' }),
  });
}
