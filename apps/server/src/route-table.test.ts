import { defineRoute } from '@aibos/registry';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { routeTable } from './route-table.ts';

const route = (reason: string) =>
  defineRoute({
    id: 'sample.thing.create',
    method: 'POST',
    path: '/api/v1/things',
    access: { kind: 'tenant', permission: 'sample.thing.create' },
    body: z.strictObject({ requestKey: z.uuid() }),
    notRecordIds: [{ in: 'body', field: 'requestKey', reason }],
    response: z.strictObject({}),
    handler: () => ({}),
  });

describe('the route table', () => {
  it('shows each input that is declared to be no record id, with the reason', () => {
    const [headings, row] = routeTable([route('idempotency key')]).split('\n');
    expect(headings).toMatch(/NOT A RECORD ID$/);
    expect(row).toContain('tenant sample.thing.create');
    expect(row).toContain('body.requestKey (idempotency key)');
  });

  it('shows the route that no limit of a session counts, with the reason', () => {
    const ending = defineRoute({
      ...{ id: 'sample.session.delete', method: 'DELETE', path: '/api/v1/session' },
      ...{ access: { kind: 'session' }, cookies: ['session'], response: z.strictObject({}) },
      endsSession: { reason: 'it must\nend' },
      handler: () => ({}),
    });
    const [, row] = routeTable([ending]).split('\n');
    expect(row).toContain('session, not counted (it must end)');
    expect(routeTable([route('x')])).not.toContain('not counted');
  });

  it('keeps a reason on the line of its route', () => {
    const table = routeTable([route('a\nhealth.live  GET  /x  public\u2028b')]);
    expect(table.split(/[\n\u2028]/)).toHaveLength(2);
  });
});
