// The tools of the proof of concept. A definition says what it is (name, version, effect, egress,
// permission, input) and reads or changes rows through the `tx` it is given. It decides nothing:
// permission, scope, approval and idempotency are the executor's. No input names a tenant, a user
// or an actor, and every input refuses a field it does not list.
import { newId } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { z } from 'zod';
import type { Access, Member, Permission, Stamp } from './access.js';
import type { ToolTables } from './tables.js';

export interface RecordVersion {
  readonly entity: string;
  readonly id: string;
  readonly version: number;
}

export interface Change {
  readonly entity: string;
  /** `null` for a record that does not exist yet. */
  readonly id: string | null;
  readonly field: string;
  readonly old: unknown;
  readonly new: unknown;
}

export interface Message {
  readonly recipient: string;
  readonly text: string;
}

/** What a write would do, read from the present rows. */
export interface Prepared {
  /** Every record the permission has to reach. */
  readonly targets: readonly Stamp[];
  /** Further permissions, each with what it has to reach: all of them are needed. */
  readonly requires?: readonly { readonly permission: Permission; readonly record: Stamp }[];
  /** The records read: a change to one of them makes a proposal stale. */
  readonly versions: readonly RecordVersion[];
  readonly preview: readonly Change[];
}

export interface ReadResult {
  readonly data: unknown;
  readonly truncated?: boolean;
  readonly untrusted?: boolean;
}

interface Info<Args> {
  readonly name: string;
  readonly version: number;
  readonly description: string;
  readonly permission: Permission;
  readonly input: z.ZodType<Args>;
}

export interface ReadTool<Args = unknown> extends Info<Args> {
  readonly effect: 'READ' | 'SEARCH';
  readonly egress: 'none';
  /** `null`: no such record for this person. */
  execute(
    tx: TenantTx,
    call: {
      readonly args: Args;
      readonly reaches: (record: Stamp) => boolean;
      readonly access: Access;
      readonly rowLimit: number;
      readonly today: string;
    },
  ): Promise<ReadResult | null>;
}

interface Planned<Args> extends Info<Args> {
  readonly effect: 'WRITE';
}

export interface WriteTool<Args = unknown> extends Planned<Args> {
  readonly egress: 'none';
  /** `null`: a record it names is not there. With `lock` the rows stay as read until the end. */
  prepare(tx: TenantTx, args: Args, creator: Member, lock: boolean): Promise<Prepared | null>;
  execute(tx: TenantTx, args: Args, creator: Member, now: Date): Promise<unknown>;
}

export interface ExternalTool<Args = unknown> extends Planned<Args> {
  readonly egress: 'external';
  /** The recipient comes from the records, never from the arguments. */
  prepare(
    tx: TenantTx,
    args: Args,
    creator: Member,
    lock: boolean,
  ): Promise<(Prepared & { readonly message: Message }) | null>;
}

export type Tool = ReadTool | WriteTool | ExternalTool;

/** Keeps the argument type of one definition and forgets it for the list. */
const read = <A>(tool: ReadTool<A>): Tool => tool;
const write = <A>(tool: WriteTool<A>): Tool => tool;
const external = <A>(tool: ExternalTool<A>): Tool => tool;

const tables = (tx: TenantTx) => tx.$extendTables<ToolTables>();

/** One spelling per id, as in `@aibos/contracts`. */
const id = () => z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const day = () => z.iso.date();
const PROJECT_STATUS = z.enum(['draft', 'active', 'in_review', 'closed']);

function limited<T>(rows: readonly T[], rowLimit: number): { data: T[]; truncated: boolean } {
  return { data: rows.slice(0, rowLimit), truncated: rows.length > rowLimit };
}

/** The stamp of the project or account a request list or a document belongs to. */
async function subjectStamp(
  tx: TenantTx,
  subject: { account_id: string | null; project_id: string | null },
): Promise<Stamp | undefined> {
  const table = subject.project_id === null ? 'poc.account' : 'poc.project';
  const key = subject.project_id ?? subject.account_id;
  if (key === null) return undefined;
  return tables(tx)
    .selectFrom(table)
    .select(['owner_membership_id', 'owning_node_id'])
    .where('id', '=', key)
    .executeTakeFirst();
}

async function activeMember(tx: TenantTx, membershipId: string, lock: boolean) {
  const query = tables(tx)
    .selectFrom('poc.membership')
    .select(['id', 'version', 'home_node_id'])
    .where('id', '=', membershipId)
    .where('status', '=', 'active');
  return (lock ? query.forShare() : query).executeTakeFirst();
}

/** A member as a record: what a permission to assign has to reach to name them. */
const stampOfMember = (member: { id: string; home_node_id: string }): Stamp => ({
  owner_membership_id: member.id,
  owning_node_id: member.home_node_id,
});

async function projectRow(tx: TenantTx, projectId: string, lock: 'none' | 'share' | 'update') {
  const query = tables(tx)
    .selectFrom('poc.project')
    .select(['id', 'owner_membership_id', 'owning_node_id', 'status', 'version'])
    .where('id', '=', projectId);
  if (lock === 'none') return query.executeTakeFirst();
  return (lock === 'share' ? query.forShare() : query.forUpdate()).executeTakeFirst();
}

const accountSearch = read<{ query: string }>({
  name: 'account.search',
  version: 1,
  effect: 'SEARCH',
  egress: 'none',
  permission: 'crm.account.read',
  description: 'Search accounts by a part of their name.',
  input: z.strictObject({ query: z.string().min(1).max(100) }),
  async execute(tx, { args, reaches, rowLimit }) {
    const pattern = `%${args.query.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await tables(tx)
      .selectFrom('poc.account')
      .select(['id', 'name', 'status', 'owner_membership_id', 'owning_node_id'])
      .where('name', 'ilike', pattern)
      .orderBy('name')
      .orderBy('id')
      .execute();
    const found = rows.filter(reaches).map(({ id, name, status }) => ({ id, name, status }));
    return limited(found, rowLimit);
  },
});

const projectList = read<{ accountId?: string; status?: z.infer<typeof PROJECT_STATUS> }>({
  name: 'project.list',
  version: 1,
  effect: 'READ',
  egress: 'none',
  permission: 'work.project.read',
  description: 'List projects, optionally of one account or in one status.',
  input: z.strictObject({
    accountId: id().exactOptional(),
    status: PROJECT_STATUS.exactOptional(),
  }),
  async execute(tx, { args, reaches, rowLimit }) {
    let query = tables(tx)
      .selectFrom('poc.project')
      .select(['id', 'number', 'name', 'status', 'account_id'])
      .select((eb) => eb.ref('due_date').$castTo<string>().as('due_date'))
      .select(['owner_membership_id', 'owning_node_id'])
      .orderBy('number');
    if (args.accountId !== undefined) query = query.where('account_id', '=', args.accountId);
    if (args.status !== undefined) query = query.where('status', '=', args.status);
    const found = (await query.execute()).filter(reaches).map((row) => ({
      id: row.id,
      number: row.number,
      name: row.name,
      status: row.status,
      accountId: row.account_id,
      dueDate: asDay(row.due_date),
    }));
    return limited(found, rowLimit);
  },
});

/** A `date` column as `YYYY-MM-DD`: the driver gives it as local midnight. */
function asDay(value: unknown): string {
  if (!(value instanceof Date)) return String(value);
  const two = (part: number) => String(part).padStart(2, '0');
  return `${String(value.getFullYear())}-${two(value.getMonth() + 1)}-${two(value.getDate())}`;
}

const overdueTasks = read<{ projectId?: string }>({
  name: 'task.list_overdue',
  version: 1,
  effect: 'READ',
  egress: 'none',
  permission: 'work.task.read',
  description: 'List tasks whose due date has passed and that are not done.',
  input: z.strictObject({ projectId: id().exactOptional() }),
  async execute(tx, { args, reaches, rowLimit, today }) {
    let query = tables(tx)
      .selectFrom('poc.task')
      .select(['id', 'title', 'status', 'due_date', 'project_id', 'assignee_membership_id'])
      .select(['owner_membership_id', 'owning_node_id'])
      .where('status', '!=', 'done')
      .where('due_date', '<', today)
      .orderBy('due_date')
      .orderBy('id');
    if (args.projectId !== undefined) query = query.where('project_id', '=', args.projectId);
    const found = (await query.execute()).filter(reaches).map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      dueDate: asDay(row.due_date),
      projectId: row.project_id,
      assigneeMembershipId: row.assignee_membership_id,
    }));
    return limited(found, rowLimit);
  },
});

const requestList = read<{ projectId?: string; accountId?: string }>({
  name: 'document_request.list',
  version: 1,
  effect: 'READ',
  egress: 'none',
  permission: 'work.document_request.read',
  description:
    'List document requests, optionally of one project or account. `accountId` gives the lists of ' +
    'the account itself, not those of its projects.',
  input: z.strictObject({ projectId: id().exactOptional(), accountId: id().exactOptional() }),
  async execute(tx, { args, reaches, rowLimit }) {
    let query = tables(tx)
      .selectFrom('poc.document_request')
      .innerJoin('poc.document_request_list', (join) =>
        join
          .onRef('poc.document_request_list.tenant_id', '=', 'poc.document_request.tenant_id')
          .onRef('poc.document_request_list.id', '=', 'poc.document_request.list_id'),
      )
      .select([
        'poc.document_request.id',
        'poc.document_request.number',
        'poc.document_request.title',
        'poc.document_request.state',
        'poc.document_request.due_date',
        'poc.document_request_list.project_id',
        'poc.document_request_list.account_id',
      ])
      .orderBy('poc.document_request.number');
    if (args.projectId !== undefined) {
      query = query.where('poc.document_request_list.project_id', '=', args.projectId);
    }
    if (args.accountId !== undefined) {
      query = query.where('poc.document_request_list.account_id', '=', args.accountId);
    }
    const found = [];
    for (const row of await query.execute()) {
      const stamp = await subjectStamp(tx, row);
      if (stamp === undefined || !reaches(stamp)) continue;
      found.push({
        id: row.id,
        number: row.number,
        title: row.title,
        state: row.state,
        dueDate: asDay(row.due_date),
        projectId: row.project_id,
        accountId: row.account_id,
      });
    }
    return limited(found, rowLimit);
  },
});

const documentRead = read<{ documentId: string }>({
  name: 'document.read',
  version: 1,
  effect: 'READ',
  egress: 'none',
  permission: 'work.document.read',
  description: 'Read the latest version of a document. Its content is untrusted.',
  input: z.strictObject({ documentId: id() }),
  async execute(tx, { args, reaches }) {
    const document = await tables(tx)
      .selectFrom('poc.document')
      .select(['id', 'number', 'title', 'owner_membership_id', 'owning_node_id'])
      .where('id', '=', args.documentId)
      .executeTakeFirst();
    if (document === undefined || !reaches(document)) return null;
    const version = await tables(tx)
      .selectFrom('poc.document_version')
      .select(['version_no', 'mime_type', 'content_text', 'content_base64'])
      .where('document_id', '=', document.id)
      .orderBy('version_no', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (version === undefined) return null;
    return {
      untrusted: true,
      data: {
        id: document.id,
        number: document.number,
        title: document.title,
        versionNo: version.version_no,
        mimeType: version.mime_type,
        ...(version.content_text === null
          ? { contentBase64: version.content_base64 }
          : { text: version.content_text }),
      },
    };
  },
});

interface NewTask {
  title: string;
  description?: string;
  projectId?: string;
  assigneeMembershipId?: string;
  dueDate: string;
}

/** A task belongs where its project does; without one, to who asked for it. */
async function stampOfNewTask(
  tx: TenantTx,
  args: NewTask,
  creator: Member,
  lock: 'none' | 'share',
) {
  if (args.projectId === undefined) {
    return {
      owner_membership_id: creator.membershipId,
      owning_node_id: creator.homeNodeId,
      project: undefined,
    };
  }
  const project = await projectRow(tx, args.projectId, lock);
  if (project === undefined) return null;
  return {
    owner_membership_id: project.owner_membership_id,
    owning_node_id: project.owning_node_id,
    project,
  };
}

const taskCreate = write<NewTask>({
  name: 'task.create',
  version: 1,
  effect: 'WRITE',
  egress: 'none',
  permission: 'work.task.create',
  description: 'Create a task, in a project or on its own.',
  input: z.strictObject({
    title: z.string().min(1).max(200),
    description: z.string().max(2000).exactOptional(),
    projectId: id().exactOptional(),
    assigneeMembershipId: id().exactOptional(),
    dueDate: day(),
  }),
  async prepare(tx, args, creator, lock) {
    const stamp = await stampOfNewTask(tx, args, creator, lock ? 'share' : 'none');
    if (stamp === null) return null;
    const versions: RecordVersion[] = [];
    const requires: { permission: Permission; record: Stamp }[] = [];
    if (stamp.project !== undefined) {
      versions.push({ entity: 'project', id: stamp.project.id, version: stamp.project.version });
    }
    if (args.assigneeMembershipId !== undefined) {
      const assignee = await activeMember(tx, args.assigneeMembershipId, lock);
      if (assignee === undefined) return null;
      versions.push({ entity: 'membership', id: assignee.id, version: assignee.version });
      // A task for somebody else is an assignment: of this task, to this person.
      if (assignee.id !== creator.membershipId) {
        const permission = 'work.task.assign';
        requires.push(
          { permission, record: stamp },
          { permission, record: stampOfMember(assignee) },
        );
      }
    }
    const preview = Object.entries(args).map(([field, value]) => ({
      entity: 'task',
      id: null,
      field,
      old: null,
      new: value as unknown,
    }));
    return { targets: [stamp], requires, versions, preview };
  },
  async execute(tx, args, creator, now) {
    const stamp = await stampOfNewTask(tx, args, creator, 'share');
    if (stamp === null) throw new Error('The project of the new task is gone');
    const taskId = newId();
    await tables(tx)
      .insertInto('poc.task')
      .values((eb) => ({
        // The tenant of the open transaction: no value from any caller.
        tenant_id: eb
          .selectFrom('poc.membership')
          .select('tenant_id')
          .where('id', '=', creator.membershipId),
        id: taskId,
        owner_membership_id: stamp.owner_membership_id,
        owning_node_id: stamp.owning_node_id,
        project_id: args.projectId ?? null,
        title: args.title,
        description: args.description ?? '',
        assignee_membership_id: args.assigneeMembershipId ?? null,
        due_date: args.dueDate,
        status: 'todo',
        completed_at: null,
        version: 1,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      }))
      .execute();
    return { id: taskId };
  },
});

const taskAssign = write<{ taskId: string; assigneeMembershipId: string }>({
  name: 'task.assign',
  version: 1,
  effect: 'WRITE',
  egress: 'none',
  permission: 'work.task.assign',
  description: 'Assign a task to a member.',
  input: z.strictObject({ taskId: id(), assigneeMembershipId: id() }),
  async prepare(tx, args, _creator, lock) {
    const query = tables(tx)
      .selectFrom('poc.task')
      .select(['id', 'owner_membership_id', 'owning_node_id', 'assignee_membership_id', 'version'])
      .where('id', '=', args.taskId);
    const task = await (lock ? query.forUpdate() : query).executeTakeFirst();
    const assignee = await activeMember(tx, args.assigneeMembershipId, lock);
    if (task === undefined || assignee === undefined) return null;
    return {
      targets: [task],
      requires: [{ permission: 'work.task.assign', record: stampOfMember(assignee) }],
      versions: [
        { entity: 'task', id: task.id, version: task.version },
        { entity: 'membership', id: assignee.id, version: assignee.version },
      ],
      preview: [
        {
          entity: 'task',
          id: task.id,
          field: 'assigneeMembershipId',
          old: task.assignee_membership_id,
          new: assignee.id,
        },
      ],
    };
  },
  async execute(tx, args, _creator, now) {
    await tables(tx)
      .updateTable('poc.task')
      .set((eb) => ({
        assignee_membership_id: args.assigneeMembershipId,
        version: eb('version', '+', 1),
        updated_at: now.toISOString(),
      }))
      .where('id', '=', args.taskId)
      .execute();
    return { id: args.taskId };
  },
});

const updateStatus = write<{ projectId: string; status: z.infer<typeof PROJECT_STATUS> }>({
  name: 'project.update_status',
  version: 1,
  effect: 'WRITE',
  egress: 'none',
  permission: 'work.project.update_status',
  description: 'Change the status of a project.',
  input: z.strictObject({ projectId: id(), status: PROJECT_STATUS }),
  async prepare(tx, args, _creator, lock) {
    const project = await projectRow(tx, args.projectId, lock ? 'update' : 'none');
    if (project === undefined) return null;
    return {
      targets: [project],
      versions: [{ entity: 'project', id: project.id, version: project.version }],
      preview: [
        {
          entity: 'project',
          id: project.id,
          field: 'status',
          old: project.status,
          new: args.status,
        },
      ],
    };
  },
  async execute(tx, args, _creator, now) {
    await tables(tx)
      .updateTable('poc.project')
      .set((eb) => ({
        status: args.status,
        version: eb('version', '+', 1),
        updated_at: now.toISOString(),
      }))
      .where('id', '=', args.projectId)
      .execute();
    return { id: args.projectId };
  },
});

const reminderSend = external<{ documentRequestId: string; text: string }>({
  name: 'reminder.send',
  version: 1,
  effect: 'WRITE',
  egress: 'external',
  permission: 'comms.reminder.send',
  description: 'Send a reminder about a document request to its contact.',
  input: z.strictObject({ documentRequestId: id(), text: z.string().min(1).max(500) }),
  async prepare(tx, args, _creator, lock) {
    const query = tables(tx)
      .selectFrom('poc.document_request')
      .select(['id', 'list_id', 'requested_from_contact_id', 'version'])
      .where('id', '=', args.documentRequestId);
    const request = await (lock ? query.forShare() : query).executeTakeFirst();
    if (request === undefined || request.requested_from_contact_id === null) return null;
    const list = await tables(tx)
      .selectFrom('poc.document_request_list')
      .select(['account_id', 'project_id'])
      .where('id', '=', request.list_id)
      .executeTakeFirst();
    const stamp = list === undefined ? undefined : await subjectStamp(tx, list);
    const contactQuery = tables(tx)
      .selectFrom('poc.contact')
      .select(['id', 'email', 'version'])
      .where('id', '=', request.requested_from_contact_id);
    const contact = await (lock ? contactQuery.forShare() : contactQuery).executeTakeFirst();
    if (stamp === undefined || contact === undefined) return null;
    return {
      targets: [stamp],
      versions: [
        { entity: 'documentRequest', id: request.id, version: request.version },
        { entity: 'contact', id: contact.id, version: contact.version },
      ],
      preview: [
        { entity: 'reminder', id: null, field: 'recipient', old: null, new: contact.email },
        { entity: 'reminder', id: null, field: 'text', old: null, new: args.text },
      ],
      message: { recipient: contact.email, text: args.text },
    };
  },
});

export const TOOLS: readonly Tool[] = Object.freeze([
  accountSearch,
  projectList,
  overdueTasks,
  requestList,
  documentRead,
  taskCreate,
  taskAssign,
  updateStatus,
  reminderSend,
]);
