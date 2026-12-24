/**
 * What `pnpm demo:a1` adds to the server, and nothing ships: one event, its consumer and the queue
 * it needs. The event is published by a route of the demonstration and acted on by its own worker.
 */
// The scripts have no `node_modules` of their own: zod is the server's, by the entry whose types
// (`index.d.cts`) are the ones that the packages are checked against.
import { z } from '../../apps/server/node_modules/zod/index.cjs';
import { defineEvent, newId } from '../../packages/contracts/src/index.ts';
import { defineConsumer } from '../../packages/events/src/index.ts';
import { createNode } from '../../packages/organization/src/index.ts';

export const CONSUMER = 'demo.a1.effect';
/** The start of the name of every node that the consumer makes. */
export const EFFECT = 'Demo etkisi';

export const EffectRequested = defineEvent({
  type: 'demo.effect.requested',
  version: 1,
  payload: z.strictObject({ parentId: z.uuid() }),
});

/** Each run of the handler makes one more node: only the event library keeps it to one. */
export const effect = defineConsumer({
  name: CONSUMER,
  event: EffectRequested,
  handle: async (tx, ctx, { parentId }) => {
    const name = `${EFFECT} ${newId()}`;
    await createNode.execute(tx, ctx, { type: 'team', parentId, name });
  },
});
