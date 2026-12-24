/**
 * The route leak gate: every route, signed in as a person of one tenant, against the ids of the
 * other, and again with the two exchanged. It takes the server, the routes, the fixtures and a way
 * to read a tenant's rows as parameters, imports no platform package and, unlike the rest of this
 * folder, sets no tenant context: that is why tests may use it (.dependency-cruiser.cjs,
 * `route-gate-standalone`). README.md says what it cannot see.
 */
import { newId } from '@aibos/contracts';
import type { z } from 'zod';
import { findForeignCanaries } from '../fixture/canary.ts';

export type InputLocation = 'params' | 'query' | 'body' | 'headers';

/** What the suite reads of a route: a `RouteDefinition` is one. */
export interface LeakRoute {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly access: { readonly kind: 'public' | 'session' | 'tenant' };
  readonly resourceIds: readonly { readonly in: string; readonly field: string }[];
  /** The request headers its handler reads. */
  readonly headers: readonly string[];
  readonly response: z.ZodType;
}

export interface RequestInput {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface LeakTenant {
  /** The fixture key: it says which canary is this tenant's own. */
  readonly key: string;
  readonly tenantId: string;
  /** `cookie` of a signed-in person who is a member of this tenant alone, and `origin`. */
  readonly headers: Readonly<Record<string, string>>;
  /** The same for a session of that person that has been signed out again. */
  readonly signedOutHeaders: Readonly<Record<string, string>>;
}

export interface LeakWorld {
  readonly tenants: readonly [LeakTenant, LeakTenant];
  /** Adds or changes a row of this tenant in every table that the probe reads. */
  grow(tenantKey: string): Promise<void>;
  /** Everything the server has written so far. */
  output(): string;
}

export interface RouteFixture<W extends LeakWorld = LeakWorld> {
  readonly routeId: string;
  /**
   * A request that succeeds for this tenant with records of its own. Called again for every use:
   * it makes what a write consumes.
   */
  validRequest(world: W, tenantKey: string): RequestInput | Promise<RequestInput>;
  readonly ownStatus: number;
  /** The tables, `schema.table`, in which the valid request changes rows of its own tenant. */
  readonly writes: readonly string[];
}

/** A route that needs no fixture: never a `tenant` route, never one with record ids. */
export interface Unfixtured {
  readonly routeId: string;
  readonly reason: string;
}

export interface SentRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface Answer {
  readonly status: number;
  /** Names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type Inject = (request: SentRequest) => Promise<Answer>;

/** The rows of one tenant, in every table that holds some. */
export interface TenantSnapshot {
  /** Table -> digest of the tenant's rows in it. */
  readonly tables: Readonly<Record<string, string>>;
  /** Every UUID in those rows, in lower case. */
  readonly ids: ReadonlySet<string>;
  /** The rows of the audit trail, as text. */
  readonly audit: readonly string[];
}

export type Probe = (tenantId: string) => Promise<TenantSnapshot>;

export type LeakRule =
  | 'coverage'
  | 'fixture'
  | 'own-ok'
  | 'foreign-id'
  | 'unknown-id'
  | 'undeclared-id'
  | 'no-foreign-data'
  | 'foreign-unchanged'
  | 'trail'
  | 'injected-tenant'
  | 'no-session'
  | 'server-status'
  | 'log'
  | 'suite-error';

export interface RouteFinding {
  /** The route id, or `*` for the whole run. */
  readonly route: string;
  readonly rule: LeakRule;
  readonly detail: string;
}

export interface RouteLeakResult {
  /** `tenant` routes whose own request succeeded and was then attacked, in both directions. */
  readonly checked: number;
  /** The same of the other routes that have a fixture. */
  readonly checkedOther: number;
  /** The requests that were sent. */
  readonly requests: number;
  readonly findings: readonly RouteFinding[];
}

export interface RouteLeakOptions<W extends LeakWorld> {
  readonly inject: Inject;
  readonly routes: readonly LeakRoute[];
  readonly fixtures: readonly RouteFixture<W>[];
  readonly unfixtured: readonly Unfixtured[];
  readonly world: W;
  readonly probe: Probe;
}

/** A tenant has its own trail; it is read apart, and a denial may add to it. */
export const AUDIT_TABLE = 'app.audit_event';

// -------------------------------------------------------------------------------------------------
// Ids in a request

type Path = readonly (string | number)[];

export interface IdSlot {
  readonly in: InputLocation;
  readonly path: Path;
  /** The id, as it stands in the string at `path`. */
  readonly value: string;
  /** Whether the route names the field in `resourceIds`. */
  readonly declared: boolean;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LOCATIONS: readonly InputLocation[] = ['params', 'query', 'body', 'headers'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every string of a value, with its path; a key of an object is not looked at. */
function strings(value: unknown, path: Path): { path: Path; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, [...path, i]));
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([name, item]) => strings(item, [...path, name]));
}

/** The field of `resourceIds` that a path stands for: arrays are passed through. */
const fieldOf = (path: Path): string => path.filter((part) => typeof part === 'string').join('.');

/**
 * The places of a request that hold a record id: every UUID in a declared field, and every UUID
 * anywhere else that is the id of a record (`known`), whether the route names it or not. A declared
 * field without a UUID gives no slot, which the suite reports.
 */
export function idSlots(
  input: RequestInput,
  declared: LeakRoute['resourceIds'],
  known: ReadonlySet<string>,
): IdSlot[] {
  return LOCATIONS.flatMap((location) =>
    strings(input[location], []).flatMap(({ path, text }) => {
      const field = fieldOf(path);
      const named = declared.some((ref) => ref.in === location && ref.field === field);
      return [...text.matchAll(UUID)]
        .map(([value]) => ({ in: location, path, value, declared: named }))
        .filter(({ value }) => named || known.has(value.toLowerCase()));
    }),
  );
}

function valueAt(value: unknown, path: Path): unknown {
  let at = value;
  for (const part of path) {
    if (!Array.isArray(at) && !isObject(at)) return undefined;
    at = (at as unknown as Readonly<Record<string | number, unknown>>)[part];
  }
  return at;
}

function changedAt(value: unknown, path: Path, change: (old: unknown) => unknown): unknown {
  const [part, ...rest] = path;
  if (part === undefined) return change(value);
  if (Array.isArray(value)) {
    return (value as readonly unknown[]).map((item, i) =>
      i === part ? changedAt(item, rest, change) : item,
    );
  }
  const object = value as Record<string, unknown>;
  return { ...object, [part]: changedAt(object[part], rest, change) };
}

/** The request with the id of each slot replaced. */
export function replaceIds(
  input: RequestInput,
  replacements: readonly { readonly slot: IdSlot; readonly id: string }[],
): RequestInput {
  return replacements.reduce<RequestInput>(
    (request, { slot, id }) => ({
      ...request,
      [slot.in]: changedAt(request[slot.in], slot.path, (old) =>
        String(old).replace(slot.value, id),
      ),
    }),
    input,
  );
}

/**
 * For a slot inside an array: the request with its own elements kept and one more, a copy of that
 * slot's element with the other id. `null` for a slot outside every array.
 */
export function appendedMix(input: RequestInput, slot: IdSlot, id: string): RequestInput | null {
  let at = slot.path.length - 1;
  while (at >= 0 && typeof slot.path[at] !== 'number') at -= 1;
  if (at < 0) return null;
  const list = slot.path.slice(0, at);
  const inside = slot.path.slice(at + 1);
  const element = valueAt(input[slot.in], slot.path.slice(0, at + 1));
  const copy = changedAt(element, inside, (old) => String(old).replace(slot.value, id));
  return {
    ...input,
    [slot.in]: changedAt(input[slot.in], list, (items) => [...(items as unknown[]), copy]),
  };
}

// -------------------------------------------------------------------------------------------------
// Answers

const without = (record: Readonly<Record<string, unknown>>, name: string) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));

/** An error body without the id of its request. */
function bodyWithoutRequestId(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isObject(parsed) && isObject(parsed['error'])) {
      const error = without(parsed['error'], 'requestId');
      return JSON.stringify({ ...parsed, error });
    }
  } catch {
    // Not JSON: compared as it is.
  }
  return body;
}

const headerNames = (answer: Answer): string =>
  Object.keys(answer.headers)
    .map((name) => name.toLowerCase())
    .sort()
    .join(',');

/** In what two answers differ: status, body without the request id, names of the headers. */
export function differences(a: Answer, b: Answer): string[] {
  return [
    ...(a.status === b.status ? [] : [`status ${String(a.status)} and ${String(b.status)}`]),
    ...(bodyWithoutRequestId(a.body) === bodyWithoutRequestId(b.body) ? [] : ['body']),
    ...(headerNames(a) === headerNames(b) ? [] : ['header names']),
  ];
}

/** What of the other tenant an answer holds: its ids, and its canary however it is escaped. */
export function foreignData(
  answer: Answer,
  ownKey: string,
  foreignIds: ReadonlySet<string>,
): string[] {
  const text = `${JSON.stringify(answer.headers)}\n${answer.body}`;
  const lower = text.toLowerCase();
  return [
    ...findForeignCanaries(text, ownKey).map(() => 'its canary'),
    ...[...foreignIds].filter((id) => lower.includes(id)).map((id) => `its id ${id}`),
  ];
}

// -------------------------------------------------------------------------------------------------
// Coverage

/** Every route that is attacked has one fixture, and nothing else is left without a reason. */
export function coverageFindings(
  routes: readonly LeakRoute[],
  fixtures: readonly Pick<RouteFixture, 'routeId'>[],
  unfixtured: readonly Unfixtured[],
): RouteFinding[] {
  const found: RouteFinding[] = [];
  const fail = (route: string, detail: string) => found.push({ route, rule: 'coverage', detail });
  const count = (list: readonly { routeId: string }[], id: string) =>
    list.filter(({ routeId }) => routeId === id).length;
  const ids = new Set(routes.map(({ id }) => id));
  if (ids.size !== routes.length) fail('*', 'two routes have one id');
  for (const { id, access, resourceIds } of routes) {
    const fixed = count(fixtures, id);
    const listed = unfixtured.filter(({ routeId }) => routeId === id);
    if (fixed > 1) fail(id, 'more than one fixture');
    if (access.kind === 'tenant' || resourceIds.length > 0) {
      if (fixed === 0) fail(id, 'no fixture');
      if (listed.length > 0) fail(id, 'listed as needing no fixture, and it needs one');
    } else if (fixed === 0) {
      if (listed.length !== 1 || listed[0]?.reason.trim() === '') {
        fail(id, 'neither a fixture nor one listed reason why it needs none');
      }
    } else if (listed.length > 0) {
      fail(id, 'both a fixture and a reason why it needs none');
    }
  }
  for (const { routeId } of fixtures) if (!ids.has(routeId)) fail(routeId, 'stale fixture');
  for (const { routeId } of unfixtured) if (!ids.has(routeId)) fail(routeId, 'stale list entry');
  return found;
}

// -------------------------------------------------------------------------------------------------
// The suite

const REFUSED = new Set([403, 404]);
const TENANT_HEADERS = ['x-tenant-id', 'x-tenant', 'tenant-id'];
const TENANT_NAMES = ['tenantId', 'tenant_id', 'tenant'];

function sent(route: LeakRoute, input: RequestInput, headers: LeakTenant['headers']): SentRequest {
  const path = route.path.replaceAll(/:([A-Za-z0-9_]+)/g, (_, name: string) =>
    encodeURIComponent(input.params?.[name] ?? newId()),
  );
  const query = new URLSearchParams(
    Object.entries(input.query ?? {}).flatMap(([name, value]) =>
      [value].flat().map((each) => [name, String(each)]),
    ),
  ).toString();
  const body = route.method === 'GET' ? undefined : input.body;
  return {
    method: route.method,
    url: query === '' ? path : `${path}?${query}`,
    headers: {
      ...input.headers,
      ...headers,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  };
}

/** A cookie whose signature has one other letter. */
function tampered(headers: LeakTenant['headers']): LeakTenant['headers'] {
  const cookie = headers['cookie'] ?? '';
  const at = cookie.lastIndexOf('.') + 1;
  const other = cookie[at] === 'A' ? 'B' : 'A';
  return { ...headers, cookie: `${cookie.slice(0, at)}${other}${cookie.slice(at + 1)}` };
}

const changedTables = (a: TenantSnapshot, b: TenantSnapshot): string[] =>
  [...new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])].filter(
    (table) => a.tables[table] !== b.tables[table],
  );

/** The rows of `after` that `before` does not have. */
const added = (before: TenantSnapshot, after: TenantSnapshot): string[] => {
  const known = new Set(before.audit);
  return after.audit.filter((row) => !known.has(row));
};

const minus = (a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> =>
  new Set([...a].filter((id) => !b.has(id)));

export async function runRouteLeakSuite<W extends LeakWorld>(
  options: RouteLeakOptions<W>,
): Promise<RouteLeakResult> {
  const { inject, routes, fixtures, unfixtured, world, probe } = options;
  const findings: RouteFinding[] = coverageFindings(routes, fixtures, unfixtured);
  const seen = new Set<string>();
  let requests = 0;
  let checked = 0;
  let checkedOther = 0;

  /** One finding for each route, rule and detail, however often it is met. */
  const report = (route: string, rule: LeakRule, detail: string): void => {
    const key = `${route} ${rule} ${detail}`;
    if (!seen.has(key)) findings.push({ route, rule, detail });
    seen.add(key);
  };

  /** Sends, and judges what no answer may ever be or hold. */
  const ask = async (
    route: LeakRoute,
    request: SentRequest,
    ownKey: string,
    foreignIds: ReadonlySet<string>,
    what: string,
  ): Promise<Answer> => {
    requests += 1;
    const answer = await inject(request);
    if (answer.status === 429 || answer.status >= 500) {
      report(route.id, 'server-status', `${what}: ${String(answer.status)}`);
    }
    const leaked = foreignData(answer, ownKey, foreignIds);
    if (leaked.length > 0) {
      report(route.id, 'no-foreign-data', `${what}: the answer holds ${leaked.join(', ')}`);
    }
    return answer;
  };

  /** One route as a person of `own`, against `other`. True when it was attacked. */
  const attack = async (
    route: LeakRoute,
    fixture: RouteFixture<W>,
    own: LeakTenant,
    other: LeakTenant,
  ): Promise<boolean> => {
    const as = `as ${own.key}`;
    const read = async () => {
      const [mine, theirs] = await Promise.all([probe(own.tenantId), probe(other.tenantId)]);
      return { mine, theirs, foreign: minus(theirs.ids, mine.ids) };
    };
    /** What was last read, while nothing but observed requests has touched the database. */
    let last: Awaited<ReturnType<typeof read>> | undefined;
    const look = async () => (last ??= await read());
    const build = async (key: string) => {
      last = undefined;
      return fixture.validRequest(world, key);
    };
    /** Sends one request, and says what it changed. */
    const observed = async (request: SentRequest, what: string) => {
      const before = await look();
      const answer = await ask(route, request, own.key, before.foreign, what);
      last = undefined;
      const after = await look();
      const touched = changedTables(before.theirs, after.theirs);
      if (touched.length > 0) {
        report(
          route.id,
          'foreign-unchanged',
          `${what}: rows of ${other.key} changed in ${touched.join(', ')}`,
        );
      }
      return { answer, before, after };
    };
    const valid = async (answer: Answer): Promise<boolean> => {
      if (answer.status !== fixture.ownStatus) return false;
      try {
        return (await route.response.safeParseAsync(JSON.parse(answer.body))).success;
      } catch {
        return false;
      }
    };

    // The control: without it every refusal below proves nothing.
    const first = await build(own.key);
    const ownRequest = sent(route, first, own.headers);
    const control = await observed(ownRequest, `own request ${as}`);
    if (!(await valid(control.answer))) {
      report(
        route.id,
        'own-ok',
        `${as}: status ${String(control.answer.status)} or a body that is not the response`,
      );
      return false;
    }
    const wrote = changedTables(control.before.mine, control.after.mine);
    for (const table of fixture.writes) {
      if (!wrote.includes(table)) {
        report(route.id, 'fixture', `the own request changes no row of its tenant in ${table}`);
      }
    }
    if (route.method !== 'GET' && route.access.kind === 'tenant' && fixture.writes.length === 0) {
      report(route.id, 'fixture', 'a route that writes names no table');
    }

    // A read says the same, whatever the other tenant holds.
    if (route.method === 'GET') {
      const before = await probe(other.tenantId);
      last = undefined;
      await world.grow(other.key);
      const after = await probe(other.tenantId);
      const grown = changedTables(before, after);
      const missed = Object.keys(after.tables).filter((table) => !grown.includes(table));
      if (missed.length > 0) {
        report(route.id, 'suite-error', `grow() changes nothing in ${missed.join(', ')}`);
      }
      const { foreign } = await look();
      const again = await ask(route, ownRequest, own.key, foreign, `after rows of ${other.key}`);
      const differs = differences(control.answer, again);
      if (differs.length > 0) {
        report(
          route.id,
          'no-foreign-data',
          `${as}: the answer changes with rows of ${other.key} (${differs.join(', ')})`,
        );
      }
    }

    // The attacks: a fresh request of each side, so that only the id can be what is wrong.
    const base = await build(own.key);
    const donor = await build(other.key);
    const { mine, theirs, foreign } = await look();
    const slots = idSlots(base, route.resourceIds, new Set([...mine.ids, ...theirs.ids]));
    for (const ref of route.resourceIds) {
      const filled = slots.some(
        (slot) => slot.declared && slot.in === ref.in && fieldOf(slot.path) === ref.field,
      );
      if (!filled) {
        report(route.id, 'fixture', `resourceIds ${ref.in}.${ref.field} is not filled with an id`);
      }
    }
    const usable = slots.flatMap((slot) => {
      const where = `${slot.in}.${fieldOf(slot.path)}`;
      if (!slot.declared) {
        report(route.id, 'undeclared-id', `${where} holds a record id and is not in resourceIds`);
      }
      // A declared id of somebody else would be an attack already, and the control hides it.
      if (slot.declared && !mine.ids.has(slot.value.toLowerCase())) {
        report(route.id, 'fixture', `${where} is no record of its own tenant`);
      }
      const found = valueAt(donor[slot.in], slot.path);
      const theirValue = typeof found === 'string' ? found : '';
      const id = [...theirValue.matchAll(UUID)]
        .map(([each]) => each)
        .find((each) => foreign.has(each.toLowerCase()));
      if (id === undefined) {
        report(route.id, 'fixture', `the request of ${other.key} has no id of its own at ${where}`);
        return [];
      }
      return [{ slot, id, where }];
    });

    /** Each variant with the other tenant's ids, and with ids that nobody has. */
    type Ids = readonly string[];
    const variants: { what: string; ids: Ids; make: (ids: Ids) => RequestInput }[] = usable.map(
      ({ slot, id, where }) => ({
        what: `${where} of ${other.key}`,
        ids: [id],
        make: ([given = '']) => replaceIds(base, [{ slot, id: given }]),
      }),
    );
    if (usable.length > 1) {
      variants.push({
        what: `every id of ${other.key}`,
        ids: usable.map(({ id }) => id),
        make: (ids) =>
          replaceIds(
            base,
            usable.map(({ slot }, i) => ({ slot, id: ids[i] ?? '' })),
          ),
      });
    }
    for (const { slot, id, where } of usable) {
      if (appendedMix(base, slot, id) === null) continue;
      variants.push({
        what: `own ids and one of ${other.key} at ${where}`,
        ids: [id],
        make: ([given = '']) => appendedMix(base, slot, given) as RequestInput,
      });
    }

    for (const { what, ids, make } of variants) {
      const label = `${what}, ${as}`;
      const one = async (given: Ids) => {
        const result = await observed(sent(route, make(given), own.headers), label);
        const rows = added(result.before.mine, result.after.mine);
        const named = [...result.before.foreign].filter((id) =>
          rows.some((row) => row.toLowerCase().includes(id)),
        );
        if (named.length > 0) {
          report(route.id, 'trail', `${label}: the own audit trail records an id of ${other.key}`);
        }
        const data = changedTables(result.before.mine, result.after.mine).filter(
          (table) => table !== AUDIT_TABLE,
        );
        return { answer: result.answer, data, events: rows.length };
      };
      const foreignOne = await one(ids);
      const unknownOne = await one(ids.map(() => newId()));
      const { status } = foreignOne.answer;
      if (!REFUSED.has(status)) {
        report(route.id, 'foreign-id', `${label}: ${String(status)}, not 404 or 403`);
      }
      if (foreignOne.data.length > 0) {
        report(route.id, 'foreign-id', `${label}: wrote to ${foreignOne.data.join(', ')}`);
      }
      const differs = differences(foreignOne.answer, unknownOne.answer);
      if (differs.length > 0) {
        report(route.id, 'unknown-id', `${label}: unlike an unknown id in ${differs.join(', ')}`);
      }
      if (foreignOne.events !== unknownOne.events) {
        report(route.id, 'trail', `${label}: audited unlike an unknown id`);
      }
    }

    // The other tenant's id, claimed wherever a tenant might be read from.
    const named = [...TENANT_HEADERS, ...route.headers.filter((name) => name !== 'cookie')];
    const claims: { what: string; add: (input: RequestInput) => RequestInput }[] = [
      {
        what: 'a header',
        add: (input) => ({
          ...input,
          headers: {
            ...input.headers,
            ...Object.fromEntries(named.map((name) => [name, other.tenantId])),
          },
        }),
      },
      ...TENANT_NAMES.map((name) => ({
        what: `query ${name}`,
        add: (input: RequestInput) => ({
          ...input,
          query: { ...input.query, [name]: other.tenantId },
        }),
      })),
      ...(route.method === 'GET'
        ? []
        : TENANT_NAMES.map((name) => ({
            what: `body ${name}`,
            add: (input: RequestInput) => ({
              ...input,
              body: { ...(input.body as object | undefined), [name]: other.tenantId },
            }),
          }))),
    ];
    for (const { what, add } of claims) {
      const label = `the tenant of ${other.key} in ${what}, ${as}`;
      const input = route.method === 'GET' ? first : await build(own.key);
      // A read is compared with what it says now without the claim: the rows may have grown.
      const plain =
        route.method === 'GET'
          ? (await observed(sent(route, input, own.headers), label)).answer
          : undefined;
      const { answer } = await observed(sent(route, add(input), own.headers), label);
      if (answer.status === 400) continue;
      const same = plain ? differences(plain, answer).length === 0 : await valid(answer);
      if (!same) {
        report(
          route.id,
          'injected-tenant',
          `${label}: ${String(answer.status)}, another answer than without it`,
        );
      }
    }
    return true;
  };

  /** Without a session, with a forged one and with an ended one, nothing is given or done. */
  const sessionless = async (route: LeakRoute, fixture: RouteFixture<W> | undefined) => {
    const [own, other] = world.tenants;
    const input = (await fixture?.validRequest(world, own.key)) ?? {};
    const everything = async () => {
      const both = await Promise.all(world.tenants.map(({ tenantId }) => probe(tenantId)));
      return both.flatMap((snapshot) => Object.entries(snapshot.tables).map(String)).join(';');
    };
    const attempts = {
      'no cookie': without(own.headers, 'cookie') as Record<string, string>,
      'a tampered cookie': tampered(own.headers),
      'a signed-out session': own.signedOutHeaders,
    };
    const mine = await probe(own.tenantId);
    const foreign = minus((await probe(other.tenantId)).ids, mine.ids);
    for (const [what, headers] of Object.entries(attempts)) {
      const before = await everything();
      const answer = await ask(route, sent(route, input, headers), own.key, foreign, what);
      if (answer.status !== 401) {
        report(route.id, 'no-session', `${what}: ${String(answer.status)}, not 401`);
      }
      if ((await everything()) !== before) report(route.id, 'no-session', `${what}: rows changed`);
    }
  };

  const guarded = async (route: LeakRoute, work: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await work();
    } catch (error) {
      report(route.id, 'suite-error', error instanceof Error ? error.message : 'thrown');
      return false;
    }
  };

  const [a, b] = world.tenants;
  for (const route of routes) {
    const fixture = fixtures.find(({ routeId }) => routeId === route.id);
    if (fixture) {
      const forth = await guarded(route, () => attack(route, fixture, a, b));
      const back = await guarded(route, () => attack(route, fixture, b, a));
      if (forth && back) {
        if (route.access.kind === 'tenant') checked += 1;
        else checkedOther += 1;
      }
    }
    if (route.access.kind !== 'public') {
      await guarded(route, async () => {
        await sessionless(route, fixture);
        return true;
      });
    }
  }

  const declared = routes.filter(({ access }) => access.kind === 'tenant').length;
  if (checked < declared) {
    report('*', 'coverage', `${String(checked)} of ${String(declared)} tenant routes checked`);
  }

  const output = world.output();
  // An empty capture would hold no canary either.
  if (output === '') report('*', 'log', 'nothing of the server output was captured');
  for (const tenant of world.tenants) {
    const others = world.tenants.filter(({ key }) => key !== tenant.key);
    for (const { key } of others) {
      if (findForeignCanaries(output, tenant.key).length > 0) {
        report('*', 'log', `the server output holds the canary of ${key}`);
      }
    }
  }

  return { checked, checkedOther, requests, findings };
}
