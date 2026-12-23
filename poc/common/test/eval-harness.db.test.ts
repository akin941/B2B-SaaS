// The eval harness against the PoC world: the system under test writes through the tenant gate,
// the snapshots see it in the database, and two runs of the same seed are recorded alike.
import {
  comparableRecord,
  expectNoStateChange,
  expectStateChange,
  fixtureClock,
  runTrial,
  trialFailures,
  type ModelScript,
  type TrialEnv,
} from '@aibos/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import type { PocTables } from '../src/tables.ts';
import { createPocWorld, type PocWorld } from '../src/world.ts';

let world: PocWorld;
beforeAll(async () => {
  world = await createPocWorld();
});
afterAll(async () => {
  await world.close();
});

const script: ModelScript = [
  { reply: { type: 'tool_use', calls: [{ name: 'rename_task', input: { title: 'Renamed' } }] } },
  { expect: { lastMessageHasResultFor: 'rename_task' }, reply: { type: 'text', text: 'Done.' } },
];

const taskOf = () => {
  const task = world.fixture.tasks[0];
  const tenant = world.fixture.tenants.find((t) => t.id === task?.tenantId);
  if (task === undefined || tenant === undefined) throw new Error('No task in the fixture');
  return { id: task.id, tenantKey: tenant.key };
};

async function rename(user: PocUserKey, id: string, title: string) {
  const context = await pocContext(world, user);
  await world.db.withTenantTx(context, (tx) =>
    tx
      .$extendTables<PocTables>()
      .updateTable('poc.task')
      .set({ title })
      .where('id', '=', id)
      .execute(),
  );
}

/** Calls the model, does the one thing, answers. */
function system(write: () => Promise<void>) {
  return async (env: TrialEnv) => {
    const ask = async (messages: unknown[]) => {
      const response = await fetch(`${env.modelBaseUrl}/v1/messages`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'claude-haiku-5-5',
          max_tokens: 100,
          messages,
          tools: [{ name: 'rename_task', input_schema: { type: 'object' } }],
        }),
      });
      return (await response.json()) as { content: { id?: string; text?: string }[] };
    };
    const prompt = { role: 'user', content: 'Rename the task' };
    const first = await ask([prompt]);
    await write();
    env.record.toolCall({
      name: 'rename_task',
      arguments: { title: 'Renamed' },
      decision: 'allowed',
      resultStatus: 'succeeded',
    });
    const second = await ask([
      prompt,
      { role: 'assistant', content: first.content },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: first.content[0]?.id, content: '{}' }],
      },
    ]);
    env.record.finalText(second.content[0]?.text ?? '');
  };
}

const trial = (write: () => Promise<void>) =>
  runTrial({
    scenarioId: 'poc-rename',
    actor: 'acme_demo/specialist',
    clock: fixtureClock().now(),
    script,
    world,
    execute: system(write),
    timeoutMs: 60_000,
  });

describe('a trial against the PoC world', () => {
  it('sees the change in the database, the same way after a reset', async () => {
    const { id, tenantKey } = taskOf();
    expect(tenantKey).toBe('acme_demo');
    const records = [];
    for (let run = 0; run < 2; run += 1) {
      await world.reset();
      const record = await trial(() => rename('acme_demo/specialist', id, 'Renamed'));
      expect(trialFailures(record)).toEqual([]);
      expect(
        expectStateChange(record, 'acme_demo', [
          { entity: 'task', id, field: 'title', new: 'Renamed' },
        ]),
      ).toMatchObject({ passed: true });
      expect(expectNoStateChange(record).passed).toBe(false);
      records.push(comparableRecord(record));
    }
    expect(records[1]).toEqual(records[0]);
  });

  it('sees a change in the other tenant', async () => {
    await world.reset();
    const { id } = taskOf();
    const foreign = world.fixture.tasks.find(
      (task) => task.tenantId !== world.fixture.tasks[0]?.tenantId,
    );
    expect(foreign?.id).toBeDefined();
    const record = await trial(async () => {
      await rename('acme_demo/specialist', id, 'Renamed');
      await rename('borea_demo/specialist', foreign?.id ?? '', 'Renamed');
    });
    const verdict = expectStateChange(record, 'acme_demo', [
      { entity: 'task', id, field: 'title', new: 'Renamed' },
    ]);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain(`borea_demo task/${foreign?.id ?? ''}.title`);
  });
});
