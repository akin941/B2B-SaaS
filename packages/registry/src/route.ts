/**
 * The only way to declare an HTTP route. A route says who may call it and what goes in and out;
 * the server accepts nothing that was not made by `defineRoute` (README.md).
 */
import { isPermissionKey, type PermissionKey } from '@aibos/authz';
import { MAX_ACTION_KEY_CHARS, type RequestId, type TenantContext } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import type { ResolvedSession } from '@aibos/identity';
import type { z } from 'zod';
import { definitionOf, walkSchema, type Walked } from './schema.ts';

export type RouteAccess =
  /** Anyone, signed in or not: sign-in, health. */
  | { readonly kind: 'public'; readonly reason: string }
  /** A signed-in person, no tenant data. */
  | { readonly kind: 'session' }
  /** A member of the active tenant who holds the permission. */
  | { readonly kind: 'tenant'; readonly permission: PermissionKey };

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type InputLocation = 'params' | 'query' | 'body';

/** An input that names a record: the cross-tenant tests replace it with another tenant's id. */
export interface ResourceIdRef {
  readonly in: InputLocation;
  /** Dotted path, for example `lines.accountId`; arrays are passed through. */
  readonly field: string;
}

/** An input that looks like a record id and is none, with the reason, for the reviewer. */
export interface NotRecordIdRef extends ResourceIdRef {
  readonly reason: string;
}

export interface RouteInput<P = unknown, Q = unknown, B = unknown> {
  readonly params: P;
  readonly query: Q;
  readonly body: B;
}

interface CommonArgs<I> {
  readonly input: I;
  readonly requestId: RequestId;
}

/** The cookies a route may handle: only the one of the session. */
export type RouteCookie = 'session';

/**
 * Notes `Set-Cookie` values as the authentication port made them. The server sends them with a
 * response that passed its schema, and with no other answer.
 */
export interface CookieRecorder {
  /**
   * For a session that begins. `unsent` takes it back: the server calls it where these cookies went
   * to nobody, because the handler failed, answered against its schema or was given up on.
   */
  set(values: readonly string[], unsent: () => Promise<void>): void;
  /** For one that ended. */
  clear(values: readonly string[]): void;
}

type Cookies = readonly RouteCookie[] | undefined;
type Names = readonly string[] | undefined;

/** What a handler gets beside its input: what its route has declared, and nothing it has not. */
export type HandlerArgs<
  A extends RouteAccess,
  I = RouteInput,
  C extends Cookies = undefined,
  H extends Names = undefined,
  N extends boolean = false,
> = CommonArgs<I> &
  (A extends { readonly kind: 'tenant' }
    ? { readonly ctx: TenantContext; readonly db: Db }
    : A extends { readonly kind: 'session' }
      ? { readonly session: ResolvedSession }
      : unknown) &
  (C extends readonly RouteCookie[] ? { readonly cookies: CookieRecorder } : unknown) &
  (H extends readonly string[]
    ? { readonly headers: Readonly<Partial<Record<H[number], string>>> }
    : unknown) &
  (N extends true ? { readonly clientAddress: string } : unknown);

/** A handler as the server calls it; `defineRoute` is where its types are checked. */
export type RouteHandler = (args: CommonArgs<RouteInput>) => unknown;

export interface RouteDefinition {
  /** Stable, for example `organization.tree.read`. */
  readonly id: string;
  readonly method: RouteMethod;
  readonly path: string;
  readonly access: RouteAccess;
  readonly params?: z.ZodType;
  readonly query?: z.ZodType;
  readonly body?: z.ZodType;
  readonly response: z.ZodType;
  readonly resourceIds: readonly ResourceIdRef[];
  readonly notRecordIds: readonly NotRecordIdRef[];
  /** Empty for a route that neither sets nor clears one. */
  readonly cookies: readonly RouteCookie[];
  /** The request headers its handler reads, in lower case. */
  readonly headers: readonly string[];
  /** Whether its handler learns the address of the client. */
  readonly clientAddress: boolean;
  /** Of the route that ends the session: why the limit of a session does not count it. */
  readonly endsSession?: { readonly reason: string };
  /**
   * Of a tenant route that is no `GET` and changes nothing (a search): it takes a read permission,
   * and the route leak gate judges it as a read.
   */
  readonly reads?: true;
  readonly handler: RouteHandler;
}

type Optional = z.ZodType | undefined;
type Parsed<S extends Optional> = S extends z.ZodType ? z.output<S> : undefined;

export interface RouteSpec<
  A extends RouteAccess,
  R extends z.ZodType,
  P extends Optional,
  Q extends Optional,
  B extends Optional,
  C extends Cookies,
  H extends Names,
  N extends boolean,
> {
  readonly id: string;
  readonly method: RouteMethod;
  readonly path: string;
  readonly access: A;
  readonly params?: P;
  readonly query?: Q;
  readonly body?: B;
  readonly response: R;
  readonly resourceIds?: readonly ResourceIdRef[];
  readonly notRecordIds?: readonly NotRecordIdRef[];
  /** `['session']`: the handler sets or clears the cookie of the session. */
  readonly cookies?: C;
  /** Request headers the handler needs, by their names in lower case. */
  readonly headers?: H;
  /** The address of the client as the server resolved it, behind the proxies it trusts. */
  readonly clientAddress?: N;
  /**
   * The one exemption from the requests that a session has in a minute, and only for the `DELETE`
   * that ends it. It says why, for the reviewer.
   */
  readonly endsSession?: { readonly reason: string };
  /** A tenant route that is no `GET` and only reads. */
  readonly reads?: true;
  readonly handler: (
    args: HandlerArgs<A, RouteInput<Parsed<P>, Parsed<Q>, Parsed<B>>, C, H, N>,
  ) => z.input<R> | Promise<z.input<R>>;
}

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const LOCATIONS = ['params', 'query', 'body'] as const;
const KEYS = new Set([
  ...['id', 'method', 'path', 'access', 'response', 'resourceIds', 'notRecordIds', 'handler'],
  ...['cookies', 'headers', 'clientAddress', 'endsSession', 'reads'],
  ...LOCATIONS,
]);
const ID = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;
const PATH = /^\/api\/v1(\/(:[A-Za-z][A-Za-z0-9_]*|[a-z0-9]+([._-][a-z0-9]+)*))+$/;
/**
 * Who is calling and for which tenant is never an input: it comes from the session. A guard against
 * a route author's mistake only: isolation does not depend on the name of a field, because the
 * database takes the tenant from the context that the server issued.
 */
const CALLER = /^(tenant|actor|user|onbehalfof)(id|uuid|guid|identifier|ref|key)?s?$/;
const HEADER = /^[a-z][a-z0-9-]*$/;
/** What a client can claim about where it is: `clientAddress` is the answer to that. */
const FORWARDING = /^(forwarded|via|x-forwarded.*|x-real-ip|.*client-ip|.*connecting-ip)$/;
/** A reason is read by a person: a letter or a digit that shows. */
const VISIBLE = /[\p{L}\p{N}]/u;
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const isReason = (value: unknown): value is string =>
  typeof value === 'string' && VISIBLE.test(value.replaceAll(IGNORABLE, ''));
const ID_NAME = /^ids?$|(Id|ID|_id|-id)s?$/;

const defined = new WeakSet<object>();

/** True for what `defineRoute` returned, and for nothing that merely looks like it. */
export const isRouteDefinition = (value: unknown): value is RouteDefinition =>
  typeof value === 'object' && value !== null && defined.has(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function checkedAccess(access: unknown, fail: (what: string) => never): RouteAccess {
  if (!isRecord(access)) return fail('access is missing');
  const { kind, reason, permission, ...rest } = access;
  const extra = Object.keys(rest).length > 0;
  if (kind === 'public' && !extra && permission === undefined) {
    if (typeof reason !== 'string' || reason.trim() === '') {
      return fail('a public route says why it is public');
    }
    return Object.freeze({ kind, reason });
  }
  if (kind === 'session' && !extra && reason === undefined && permission === undefined) {
    return Object.freeze({ kind });
  }
  if (kind === 'tenant' && !extra && reason === undefined) {
    if (!isPermissionKey(permission)) return fail('a permission is named module.resource.action');
    return Object.freeze({ kind, permission });
  }
  return fail('access is not public{reason}, session or tenant{permission}');
}

/**
 * @throws TypeError naming the route and what is wrong with it: a route that cannot be declared
 * stops the start-up.
 */
export function defineRoute<
  const A extends RouteAccess,
  R extends z.ZodType,
  P extends Optional = undefined,
  Q extends Optional = undefined,
  B extends Optional = undefined,
  const C extends Cookies = undefined,
  const H extends Names = undefined,
  const N extends boolean = false,
>(spec: RouteSpec<A, R, P, Q, B, C, H, N>): RouteDefinition {
  // Read as unknown: a caller without types must be refused here, not later.
  const given = spec as unknown as Record<string, unknown>;
  const { id, method, path, response, handler, resourceIds = [], notRecordIds = [] } = given;
  const { cookies, headers = [], clientAddress = false, endsSession, reads } = given;
  const fail = (what: string): never => {
    throw new TypeError(`Route ${String(id)}: ${what}`);
  };

  const unknown = Object.keys(given).filter((key) => !KEYS.has(key));
  if (unknown.length > 0) fail(`unknown properties: ${unknown.join(', ')}`);
  if (typeof id !== 'string' || !ID.test(id)) fail('the id is a dotted lower-case name');
  // The audit records it as the action of a denial.
  if ((id as string).length > MAX_ACTION_KEY_CHARS) fail('the id is too long to audit');
  if (typeof method !== 'string' || !METHODS.includes(method)) fail('unknown method');
  if (typeof path !== 'string' || !PATH.test(path)) {
    fail('the path starts with /api/v1/ and has literal or :named segments only');
  }
  const access = checkedAccess(given['access'], fail);
  if (typeof handler !== 'function') fail('the handler is missing');
  const isSchema = (value: unknown): value is z.ZodType => isRecord(value) && '_zod' in value;
  if (!isSchema(response)) fail('the response schema is missing');
  if (method === 'GET' && given['body'] !== undefined) fail('a GET route has no body');

  const checked = <T>(build: () => T): T => {
    try {
      return build();
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'a schema cannot be read');
    }
  };
  checked(() => walkSchema(response as z.ZodType, 'response'));

  const inputs = new Map<InputLocation, Walked>();
  const schemas: Partial<Record<InputLocation, z.ZodType>> = {};
  for (const location of LOCATIONS) {
    const schema = given[location];
    if (schema === undefined) continue;
    if (!isSchema(schema) || definitionOf(schema).type !== 'object') {
      fail(`${location} is a z.strictObject`);
    }
    schemas[location] = schema as z.ZodType;
    inputs.set(
      location,
      checked(() => walkSchema(schema as z.ZodType, 'request')),
    );
  }

  const inPath = (path as string)
    .split('/')
    .filter((segment) => segment.startsWith(':'))
    .map((segment) => segment.slice(1));
  const declared = Object.keys(schemas.params ? (definitionOf(schemas.params).shape ?? {}) : {});
  if (new Set(inPath).size !== inPath.length) fail('a path parameter is named twice');
  if ([...inPath].sort().join() !== [...declared].sort().join()) {
    fail('the params schema names exactly the parameters of the path');
  }

  /** Each names a declared input. */
  const referencesIn = <T extends ResourceIdRef>(list: unknown, name: string): T[] => {
    if (!Array.isArray(list)) return fail(`${name} is a list`);
    return list.map((ref): T => {
      const { in: location, field, ...rest } = (ref ?? {}) as Partial<NotRecordIdRef>;
      const found = location && inputs.get(location)?.fields.some(({ path: p }) => p === field);
      if (!location || typeof field !== 'string' || found !== true) {
        return fail(`${name} names an input that is not declared: ${String(field)}`);
      }
      return Object.freeze({ in: location, field, ...rest }) as unknown as T;
    });
  };
  const refs = referencesIn<ResourceIdRef>(resourceIds, 'resourceIds');
  const others = referencesIn<NotRecordIdRef>(notRecordIds, 'notRecordIds');
  for (const { in: location, field, reason } of others) {
    if (!isReason(reason)) {
      fail(`${location}.${field}: notRecordIds says why it is no record id`);
    }
    if (refs.some((ref) => ref.in === location && ref.field === field)) {
      fail(`${location}.${field} cannot be a record id and not one`);
    }
  }

  for (const [location, { fields, uuids }] of inputs) {
    const named = fields.flatMap(({ name, path: field }) => (ID_NAME.test(name) ? [field] : []));
    for (const { name, path: field } of fields) {
      if (CALLER.test(name.toLowerCase().replaceAll(/[^a-z0-9]/g, ''))) {
        fail(`${location}.${field}: the tenant and the actor never come from the request`);
      }
    }
    for (const field of new Set([...named, ...uuids])) {
      const listed = [...refs, ...others].some((ref) => ref.in === location && ref.field === field);
      if (!listed) fail(`${location}.${field} looks like a record id: list it in resourceIds`);
    }
  }

  const handlesCookie = cookies !== undefined;
  if (
    handlesCookie &&
    !(Array.isArray(cookies) && cookies.length === 1 && cookies[0] === 'session')
  ) {
    fail("cookies is ['session'] or absent");
  }
  if (endsSession !== undefined) {
    const { reason, ...rest } = isRecord(endsSession) ? endsSession : {};
    if (!isReason(reason) || Object.keys(rest).length > 0) {
      fail('endsSession says why the route is not counted: { reason }');
    }
    if (method !== 'DELETE' || !handlesCookie || access.kind !== 'session') {
      fail("endsSession is only for the DELETE of a session, with cookies: ['session']");
    }
  }
  if (reads !== undefined && (reads !== true || method === 'GET' || access.kind !== 'tenant')) {
    fail('reads is true or absent, and only for a tenant route that is no GET');
  }
  if (typeof clientAddress !== 'boolean') fail('clientAddress is true or absent');
  if (!Array.isArray(headers) || new Set(headers).size !== headers.length) {
    fail('headers is a list of different names');
  }
  for (const name of headers as unknown[]) {
    if (typeof name !== 'string' || !HEADER.test(name)) {
      return fail('a header is named in lower case');
    }
    if (FORWARDING.test(name)) fail(`${name}: the address comes from clientAddress`);
    if (CALLER.test(name.replace(/^x-/, '').replaceAll('-', ''))) {
      fail(`${name}: the tenant and the actor never come from the request`);
    }
    if (name === 'authorization') fail(`${name}: who is calling is not a handler's to decide`);
    if (name === 'cookie' && !handlesCookie) {
      fail("the cookie header is only for a route with cookies: ['session']");
    }
  }

  const route: RouteDefinition = Object.freeze({
    id: id as string,
    method: method as RouteMethod,
    path: path as string,
    access,
    ...schemas,
    response: response as z.ZodType,
    resourceIds: Object.freeze(refs),
    notRecordIds: Object.freeze(others),
    cookies: Object.freeze<RouteCookie[]>(handlesCookie ? ['session'] : []),
    headers: Object.freeze([...(headers as string[])]),
    clientAddress: clientAddress as boolean,
    ...(endsSession !== undefined && {
      endsSession: Object.freeze({ reason: (endsSession as { reason: string }).reason }),
    }),
    ...(reads === true && { reads }),
    handler: handler as RouteHandler,
  });
  defined.add(route);
  return route;
}
