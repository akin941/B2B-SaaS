/** Reading the tree as the API gives it out. */
import type { TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { z } from 'zod';
import { NodeView } from './node.ts';
import { parsedInput, type Operation } from './operation.ts';
import { getOrgTree } from './tree.ts';

const Input = z.strictObject({ includeArchived: z.boolean().default(false) });
const Output = z.strictObject({ nodes: z.array(NodeView) });

export const readTree: Operation<typeof Input, typeof Output> = Object.freeze({
  id: 'organization.tree.read',
  version: 1,
  permission: 'organization.node.read',
  input: Input,
  output: Output,
  execute: async (tx: TenantTx, _ctx: TenantContext, given: z.input<typeof Input>) => {
    const { includeArchived } = parsedInput(Input, given);
    const tree = await getOrgTree(tx);
    // Without the archived ones the tree stays whole: an active node never has an archived parent.
    const shown = tree.filter(({ status }) => includeArchived || status === 'active');
    return {
      nodes: shown.map(({ id, type, parentId, name, status, version }) => ({
        ...{ id, type, parentId, name, status, version },
      })),
    };
  },
});
