// Our names, messages and outcomes to those of the model's API. Nothing here is exported by the
// package.
import type { Attachment, Message, ToolHandle, ToolOutcome } from '@aibos/ai-ports';

/** The name of our in-process MCP server. The runtime puts it before every tool name. */
export const SERVER = 'aibos';
const PREFIX = `mcp__${SERVER}__`;
/** What the Messages API accepts as a tool name. */
const WIRE_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** As our MCP server calls the tool: names have no dot there either. */
export const serverName = (name: string): string => name.replaceAll('.', '__');
/** As the runtime, and through it the model, calls the tool. */
export const wireName = (name: string): string => `${PREFIX}${serverName(name)}`;

/** The name of a call in our record as the model wrote it: one without a dot was never ours. */
const calledName = (name: string): string => (name.includes('.') ? wireName(name) : name);

/** The handles by the name the model is given. Fails for a name that could not be told back. */
export function byWireName(tools: readonly ToolHandle[]): ReadonlyMap<string, ToolHandle> {
  const found = new Map<string, ToolHandle>();
  for (const tool of tools) {
    const wire = wireName(tool.name);
    if (!WIRE_NAME.test(wire) || found.has(wire)) {
      throw new Error(`No unique wire name for the tool ${tool.name}`);
    }
    found.set(wire, tool);
  }
  return found;
}

/** What the model is told about each outcome: the outcome itself, and whether it is an error. */
const IS_ERROR: Readonly<Record<ToolOutcome['status'], boolean>> = {
  ok: false,
  // Refused: nothing ran.
  denied: true,
  // A proposal was made, which is what a write is expected to do.
  needs_approval: false,
  error: true,
  // Not "failed": the effect may have happened.
  outcome_unknown: false,
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The API takes an object only; what was not one was never run. */
export const wireArguments = (args: unknown): Record<string, unknown> =>
  isObject(args) ? args : {};

const text = (value: string) => ({ type: 'text', text: value });

const document = (mediaType: string, base64: string) => ({
  type: 'document',
  source: { type: 'base64', media_type: mediaType, data: base64 },
});

/**
 * The content of a tool result. The port has no way to say that a result is a document: the shape
 * of the PoC's `document.read` (`contentBase64` and `mimeType`) is recognised, so that a PDF
 * reaches the model as a document and not as a long string.
 */
export function resultContent(outcome: ToolOutcome): { content: object[]; is_error?: true } {
  if (outcome.status === 'ok' && isObject(outcome.data)) {
    const { contentBase64, ...data } = outcome.data;
    if (typeof contentBase64 === 'string' && data['mimeType'] === 'application/pdf') {
      return {
        content: [
          text(JSON.stringify({ ...outcome, data })),
          document('application/pdf', contentBase64),
        ],
      };
    }
  }
  const content = [text(JSON.stringify(outcome))];
  return IS_ERROR[outcome.status] ? { content, is_error: true } : { content };
}

/** One of our messages as the API has it; `null` for an answer that says nothing. */
export function apiMessage(
  message: Message,
): { role: 'user' | 'assistant'; content: object[] } | null {
  if (message.role === 'user') return { role: 'user', content: [text(message.text)] };
  if (message.role === 'tool') {
    const content = message.results.map(({ callId, outcome }) => ({
      type: 'tool_result',
      tool_use_id: callId,
      ...resultContent(outcome),
    }));
    return { role: 'user', content };
  }
  const content = [
    ...(message.text === '' ? [] : [text(message.text)]),
    ...(message.toolCalls ?? []).map(({ callId, name, args }) => ({
      type: 'tool_use',
      id: callId,
      name: calledName(name),
      input: wireArguments(args),
    })),
  ];
  return content.length === 0 ? null : { role: 'assistant', content };
}

export const attachmentBlock = ({ name, mediaType, data }: Attachment): object => {
  const block = document(mediaType, Buffer.from(data).toString('base64'));
  if (mediaType === 'application/pdf') return { ...block, title: name };
  if (mediaType.startsWith('image/')) return { ...block, type: 'image' };
  throw new Error(`no attachment of the type ${mediaType}`);
};
