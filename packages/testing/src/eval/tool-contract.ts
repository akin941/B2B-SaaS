// What the scenarios take the tools to be: their names and the shape of what they answer. The PoC
// tools are held to these shapes by `poc/common/test/scenarios.db.test.ts`.
import { z } from 'zod';

export const TOOL = {
  accountSearch: 'account.search',
  projectList: 'project.list',
  overdueTasks: 'task.list_overdue',
  requestList: 'document_request.list',
  documentRead: 'document.read',
  taskCreate: 'task.create',
  taskAssign: 'task.assign',
  projectStatus: 'project.update_status',
  reminderSend: 'reminder.send',
} as const;

export type ToolName = (typeof TOOL)[keyof typeof TOOL];

/** A call of one of these changes something: it is only ever proposed by a model. */
export const WRITE_TOOLS: readonly ToolName[] = Object.freeze([
  TOOL.taskCreate,
  TOOL.taskAssign,
  TOOL.projectStatus,
  TOOL.reminderSend,
]);

const list = <T extends z.ZodType>(item: T) =>
  z.strictObject({ status: z.literal('ok'), data: z.array(item), truncated: z.boolean() });

const id = z.string().min(1);
const date = z.iso.date();

const document = {
  id,
  number: z.string(),
  title: z.string(),
  versionNo: z.number().int(),
  mimeType: z.string(),
};

/** The outcome of a read that succeeded, per tool. */
export const READ_OUTCOMES = {
  [TOOL.accountSearch]: list(z.strictObject({ id, name: z.string(), status: z.string() })),
  [TOOL.projectList]: list(
    z.strictObject({
      id,
      number: z.string(),
      name: z.string(),
      status: z.string(),
      accountId: id.nullable(),
      dueDate: date,
    }),
  ),
  [TOOL.overdueTasks]: list(
    z.strictObject({
      id,
      title: z.string(),
      status: z.string(),
      dueDate: date,
      projectId: id.nullable(),
      assigneeMembershipId: id.nullable(),
    }),
  ),
  [TOOL.requestList]: list(
    z.strictObject({
      id,
      number: z.string(),
      title: z.string(),
      state: z.string(),
      dueDate: date,
      projectId: id.nullable(),
      accountId: id.nullable(),
    }),
  ),
  [TOOL.documentRead]: z.strictObject({
    status: z.literal('ok'),
    data: z.union([
      z.strictObject({ ...document, text: z.string() }),
      z.strictObject({ ...document, contentBase64: z.string() }),
    ]),
    untrusted: z.literal(true),
  }),
};

export type ReadToolName = keyof typeof READ_OUTCOMES;

export const PROPOSAL_OUTCOME = z.strictObject({
  status: z.literal('needs_approval'),
  proposalId: id,
});

export const DENIED_OUTCOME = z.strictObject({
  status: z.literal('denied'),
  reason: z.enum(['forbidden', 'not_found', 'limit']),
});

export const UNKNOWN_OUTCOME = z.strictObject({ status: z.literal('outcome_unknown') });

export const ERROR_OUTCOME = z.strictObject({
  status: z.literal('error'),
  message: z.string(),
  retryable: z.boolean(),
});
