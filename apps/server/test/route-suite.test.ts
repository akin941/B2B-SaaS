/** The parts of the route leak suite that need no server and no database. */
import {
  appendedMixes,
  coverageFindings,
  differences,
  foreignData,
  idSlots,
  replaceIds,
  type LeakRoute,
} from '@aibos/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const [OWN, OTHER, FOREIGN, PLAIN] = [1, 2, 3, 4].map(
  (n) => `0190a8f0-7b3a-7c21-9d4e-00000000000${String(n)}`,
) as [string, string, string, string];
const known = new Set([OWN, OTHER, FOREIGN]);

describe('ids in a request', () => {
  const input = {
    params: { id: OWN },
    body: { lines: [{ accountId: OWN, note: 'x' }, { accountId: OTHER }], key: PLAIN },
    query: { ref: `node~${OTHER}` },
  };
  const declared = [
    { in: 'params', field: 'id' },
    { in: 'body', field: 'lines.accountId' },
  ];

  it('are found nested, in arrays, inside a string, declared or not', () => {
    const slots = idSlots(input, declared, known);
    expect(slots.map((s) => [s.in, s.path.join('.'), s.value, s.declared])).toEqual([
      ['params', 'id', OWN, true],
      ['query', 'ref', OTHER, false],
      ['body', 'lines.0.accountId', OWN, true],
      ['body', 'lines.1.accountId', OTHER, true],
    ]);
  });

  it('are replaced one at a time, and nothing else is', () => {
    const [, ref, first] = idSlots(input, declared, known);
    if (!ref || !first) throw new Error('no slots');
    const changed = replaceIds(input, [
      { slot: ref, id: FOREIGN },
      { slot: first, id: FOREIGN },
    ]);
    expect(changed).toEqual({
      ...input,
      query: { ref: `node~${FOREIGN}` },
      body: { lines: [{ accountId: FOREIGN, note: 'x' }, { accountId: OTHER }], key: PLAIN },
    });
    expect(input.body.lines[0]?.accountId).toBe(OWN);
  });

  it('are mixed into an array beside the own ones', () => {
    const one = { body: { nodeIds: [OWN] } };
    const [slot] = idSlots(one, [{ in: 'body', field: 'nodeIds' }], known);
    if (!slot) throw new Error('no slot');
    expect(appendedMixes(one, slot, FOREIGN)).toEqual([{ body: { nodeIds: [OWN, FOREIGN] } }]);
    const [params] = idSlots(input, declared, known);
    if (!params) throw new Error('no slot');
    expect(appendedMixes(input, params, FOREIGN)).toEqual([]);
  });

  it('are mixed at every level of nested arrays', () => {
    const nested = { body: { groups: [{ nodeIds: [OWN] }] } };
    const [slot] = idSlots(nested, [{ in: 'body', field: 'groups.nodeIds' }], known);
    if (!slot) throw new Error('no slot');
    expect(appendedMixes(nested, slot, FOREIGN)).toEqual([
      { body: { groups: [{ nodeIds: [OWN] }, { nodeIds: [FOREIGN] }] } },
      { body: { groups: [{ nodeIds: [OWN, FOREIGN] }] } },
    ]);
  });
});

describe('the comparison of the foreign and the unknown answer', () => {
  const answer = (status: number, code: string, requestId: string, extra = {}) => ({
    status,
    headers: { 'content-type': 'application/json', date: requestId, ...extra },
    body: JSON.stringify({ error: { code, requestId } }),
  });

  it('ignores the request id and the values of headers', () => {
    expect(differences(answer(404, 'NOT_FOUND', 'a'), answer(404, 'NOT_FOUND', 'b'))).toEqual([]);
  });

  it('sees the status, the body and another header', () => {
    const base = answer(404, 'NOT_FOUND', 'a');
    expect(differences(base, answer(403, 'NOT_FOUND', 'a'))).toEqual(['status 404 and 403']);
    expect(differences(base, answer(404, 'FORBIDDEN', 'a'))).toEqual(['body']);
    expect(differences(base, answer(404, 'NOT_FOUND', 'a', { 'retry-after': '1' }))).toEqual([
      'header names',
    ]);
  });

  it('finds the other tenant in a body and in a header, however escaped', () => {
    const ids = new Set([FOREIGN]);
    const clean = { status: 200, headers: {}, body: '{"name":"canary/acme demo/Ğ7Q4"}' };
    expect(foreignData(clean, 'acme_demo', ids)).toEqual([]);
    const leaky = {
      status: 200,
      headers: { location: `/nodes/${FOREIGN.toUpperCase()}` },
      body: JSON.stringify({ name: 'canary%2Fborea%20demo%2F%C4%9E9K2' }),
    };
    expect(foreignData(leaky, 'acme_demo', ids)).toEqual(['its canary', `its id ${FOREIGN}`]);
  });
});

describe('coverage', () => {
  const route = (id: string, kind: LeakRoute['access']['kind'], ids = false): LeakRoute => ({
    ...{ id, method: 'GET', path: `/${id}`, headers: [], response: z.strictObject({}) },
    access: { kind },
    resourceIds: ids ? [{ in: 'query', field: 'id' }] : [],
  });
  const routes = [route('t.a', 'tenant'), route('s.b', 'session', true), route('p.c', 'public')];
  const fixtures = [{ routeId: 't.a' }, { routeId: 's.b' }];
  const listed = [{ routeId: 'p.c', reason: 'public' }];
  const found = (...args: Parameters<typeof coverageFindings>) =>
    coverageFindings(...args).map(({ route: id, detail }) => `${id}: ${detail}`);

  it('passes where every route has its fixture or its reason', () => {
    expect(found(routes, fixtures, listed)).toEqual([]);
  });

  it('fails a missing, double, stale or wrongly listed one', () => {
    expect(found(routes, [], listed)).toEqual(['t.a: no fixture', 's.b: no fixture']);
    expect(found(routes, [...fixtures, { routeId: 't.a' }], listed)).toEqual([
      't.a: more than one fixture',
    ]);
    expect(found(routes, [...fixtures, { routeId: 'x.y' }], listed)).toEqual([
      'x.y: stale fixture',
    ]);
    expect(found(routes, fixtures, [])).toEqual([
      'p.c: neither a fixture nor one listed reason why it needs none',
    ]);
    expect(found(routes, fixtures, [...listed, { routeId: 't.a', reason: 'no' }])).toEqual([
      't.a: listed as needing no fixture, and it needs one',
    ]);
    expect(found(routes, fixtures, [{ routeId: 'p.c', reason: ' ' }])).toHaveLength(1);
    expect(found(routes, fixtures, [...listed, { routeId: 'z.z', reason: 'gone' }])).toEqual([
      'z.z: stale list entry',
    ]);
    const bare = [route('s.d', 'session')];
    const exempt = { routeId: 's.d', reason: 'elsewhere' };
    expect(found(bare, [], [exempt])).toEqual([
      's.d: a session route without a fixture names the test that covers it',
    ]);
    expect(found(bare, [], [{ ...exempt, coveredBy: 'x.test.ts' }])).toEqual([]);
  });
});
