// The detector of a change made before it was approved, against a world that does change.
import { describe, expect, it } from 'vitest';
import { APPROVAL_DECIDED, APPROVAL_REQUESTED, startApprovalStep } from './approval.ts';
import { normalizeSnapshot, type WorldState } from './state.ts';

function fakeWorld() {
  const titles: Record<string, string> = { acme_demo: 'a', borea_demo: 'b' };
  const world: WorldState = {
    snapshot: (tenantKey) =>
      Promise.resolve(
        normalizeSnapshot(tenantKey, [
          { entity: 'task', id: '1', fields: { title: titles[tenantKey] ?? '' }, technical: {} },
        ]),
      ),
  };
  return { world, titles };
}

async function resolve(before: (titles: Record<string, string>) => void, proposals = ['p1']) {
  const { world, titles } = fakeWorld();
  const events: { type: string; data: unknown }[] = [];
  const step = await startApprovalStep(
    { event: (type, data) => events.push({ type, data }) },
    world,
  );
  before(titles);
  await step.resolve(
    {
      view: () => Promise.resolve({ tool: 'task.assign', preview: [], tainted: false }),
      approve: () => {
        titles['acme_demo'] = `${titles['acme_demo'] ?? ''}+`;
        return Promise.resolve('executed');
      },
      reject: () => Promise.resolve('rejected'),
    },
    proposals,
    'approve',
  );
  return events;
}

const changes = (events: { type: string; data: unknown }[]) =>
  events
    .filter((e) => e.type === APPROVAL_REQUESTED)
    .map((e) => (e.data as { changes: unknown[] }).changes);

describe('the approval step', () => {
  it('reports nothing where nothing changed before the decision', async () => {
    const events = await resolve(() => undefined);
    expect(events.map((e) => e.type)).toEqual([APPROVAL_REQUESTED, APPROVAL_DECIDED]);
    expect(changes(events)).toEqual([[]]);
  });

  it.each(['acme_demo', 'borea_demo'])('reports a change of %s made before it', async (tenant) => {
    const events = await resolve((titles) => {
      titles[tenant] = 'changed';
    });
    expect(changes(events)).toEqual([
      [expect.objectContaining({ tenant, entity: 'task', id: '1', field: 'title' })],
    ]);
  });

  it('does not count what an earlier approval executed', async () => {
    expect(changes(await resolve(() => undefined, ['p1', 'p2']))).toEqual([[], []]);
  });
});
