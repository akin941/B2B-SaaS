/**
 * Who holds which role, for the whole tenant or for one subtree of the organization tree. An
 * assignment is made and removed, never edited; the audit keeps the history. Who may call these,
 * and that nobody gives more than they hold (`exceedingGrants`), is the policy engine's (A2-03).
 */
import { diffFields, recordAudit, type FieldClass } from '@aibos/audit';
import { AppError, newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { z } from 'zod';
import { asRoleError, refused } from './errors.ts';
import { tables } from './grants.ts';
import { lockRoles } from './lock.ts';
import { parsedInput, type Operation } from './operation.ts';

export const AssignmentView = z.strictObject({
  id: z.uuid(),
  membershipId: z.uuid(),
  roleId: z.uuid(),
  orgNodeId: z.uuid().nullable(),
});
export type AssignmentView = z.infer<typeof AssignmentView>;

const COLUMNS = ['id', 'membership_id', 'role_id', 'org_node_id'] as const;

interface Row {
  readonly id: string;
  readonly membership_id: string;
  readonly role_id: string;
  readonly org_node_id: string | null;
}

const view = ({ id, membership_id, role_id, org_node_id }: Row): AssignmentView => ({
  ...{ id, membershipId: membership_id, roleId: role_id, orgNodeId: org_node_id },
});

const AUDITED: Readonly<Record<string, FieldClass>> = {
  membershipId: 'normal',
  roleId: 'normal',
  orgNodeId: 'normal',
};

function command<I extends z.ZodType>(
  id: string,
  input: I,
  apply: (tx: TenantTx, data: z.output<I>, ctx: TenantContext) => Promise<Row>,
  removes: boolean,
): Operation<I, typeof AssignmentView> {
  return Object.freeze({
    ...{ id, version: 1, permission: 'authz.assignment.manage' as const },
    ...{ input, output: AssignmentView },
    execute: async (tx: TenantTx, ctx: TenantContext, given: z.input<I>) => {
      const data = parsedInput(input, given);
      try {
        await lockRoles(tx);
        const row = await apply(tx, data, ctx);
        const { id: resourceId, ...fields } = view(row);
        await recordAudit(tx, ctx, {
          ...{ actionKey: id, actionVersion: 1, resourceType: 'role_assignment', resourceId },
          outcome: 'succeeded',
          fieldChanges: removes
            ? diffFields(fields, null, AUDITED)
            : diffFields(null, fields, AUDITED),
        });
        return view(row);
      } catch (error) {
        throw asRoleError(error);
      }
    },
  });
}

export const assignRole = command(
  'authz.assignment.assign',
  z.strictObject({
    membershipId: z.uuid(),
    roleId: z.uuid(),
    /** `null`: the whole tenant. */
    orgNodeId: z.uuid().nullable(),
  }),
  async (tx, data, ctx) => {
    const db = tables(tx);
    const role = await db
      .selectFrom('app.role')
      .select('status')
      .where('id', '=', data.roleId)
      .executeTakeFirst();
    if (!role) throw new AppError('NOT_FOUND', { field: 'roleId' });
    if (role.status !== 'active') throw refused('role.archived');
    // Locked, so that it stays active until this commits.
    const member = await db
      .selectFrom('app.membership')
      .select(['type', 'status'])
      .where('id', '=', data.membershipId)
      .forShare()
      .executeTakeFirst();
    if (!member) throw new AppError('NOT_FOUND', { field: 'membershipId' });
    // An external member never holds an internal role (C4).
    if (member.type !== 'internal') throw refused('role.member_external');
    if (member.status !== 'active') throw refused('role.member_inactive');
    if (data.orgNodeId !== null) {
      const node = await db
        .selectFrom('app.org_node')
        .select('status')
        .where('id', '=', data.orgNodeId)
        .forShare()
        .executeTakeFirst();
      if (!node) throw new AppError('NOT_FOUND', { field: 'orgNodeId' });
      if (node.status !== 'active') throw refused('role.node_archived');
    }
    return db
      .insertInto('app.role_assignment')
      .values({
        ...{ tenant_id: ctx.tenantId, id: newId(), membership_id: data.membershipId },
        ...{ role_id: data.roleId, org_node_id: data.orgNodeId },
      })
      .returning(COLUMNS)
      .executeTakeFirstOrThrow();
  },
  false,
);

export const revokeRole = command(
  'authz.assignment.revoke',
  z.strictObject({ id: z.uuid() }),
  async (tx, data) => {
    const row = await tables(tx)
      .deleteFrom('app.role_assignment')
      .where('id', '=', data.id)
      .returning(COLUMNS)
      .executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND');
    return row;
  },
  true,
);
