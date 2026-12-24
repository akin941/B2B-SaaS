// Our names, messages and outcomes to those of the SDK. Nothing here is exported by the package.
import type { Message, ToolHandle, ToolOutcome, Attachment } from '@aibos/ai-ports';
import type { ModelMessage } from 'ai';

/** What the Messages API accepts as a tool name. Our names have dots, which it refuses. */
const WIRE_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export const wireName = (name: string): string => name.replaceAll('.', '__');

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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The port has no way to say that a result is a document: the shape of the PoC's `document.read`
 * (`contentBase64` and `mimeType`) is recognised, so that a PDF reaches the model as a document
 * and not as a long string.
 */
function pdfOf(outcome: ToolOutcome): { base64: string; rest: unknown } | undefined {
  if (outcome.status !== 'ok' || !isObject(outcome.data)) return undefined;
  const { contentBase64, ...data } = outcome.data;
  if (typeof contentBase64 !== 'string' || data['mimeType'] !== 'application/pdf') return undefined;
  return { base64: contentBase64, rest: { ...outcome, data } };
}

/** Plain JSON, as it would be stored. */
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, never>;

export function modelOutput(outcome: ToolOutcome) {
  const pdf = pdfOf(outcome);
  if (pdf !== undefined) {
    return {
      type: 'content' as const,
      value: [
        { type: 'text' as const, text: JSON.stringify(pdf.rest) },
        {
          type: 'file' as const,
          mediaType: 'application/pdf',
          data: { type: 'data' as const, data: pdf.base64 },
        },
      ],
    };
  }
  const type = IS_ERROR[outcome.status] ? ('error-json' as const) : ('json' as const);
  return { type, value: json(outcome) };
}

/** Our record as the SDK's messages. Attachments go with the last user message. */
export function modelMessages(
  messages: readonly Message[],
  attachments: readonly Attachment[],
): ModelMessage[] {
  const lastUser = messages.findLastIndex((message) => message.role === 'user');
  if (attachments.length > 0 && lastUser < 0) throw new Error('No user message for attachments');
  return messages.flatMap((message, index): ModelMessage[] => {
    if (message.role === 'user') {
      if (index !== lastUser || attachments.length === 0) {
        return [{ role: 'user', content: message.text }];
      }
      const files = attachments.map(({ name, mediaType, data }) => ({
        type: 'file' as const,
        filename: name,
        mediaType,
        data,
      }));
      return [{ role: 'user', content: [{ type: 'text', text: message.text }, ...files] }];
    }
    if (message.role === 'tool') {
      return [
        {
          role: 'tool',
          content: message.results.map(({ callId, name, outcome }) => ({
            type: 'tool-result' as const,
            toolCallId: callId,
            toolName: wireName(name),
            output: modelOutput(outcome),
          })),
        },
      ];
    }
    const content = [
      ...(message.text === '' ? [] : [{ type: 'text' as const, text: message.text }]),
      ...(message.toolCalls ?? []).map(({ callId, name, args }) => ({
        type: 'tool-call' as const,
        toolCallId: callId,
        toolName: wireName(name),
        // The API takes an object only; what was not one was never run.
        input: isObject(args) ? args : {},
      })),
    ];
    return content.length === 0 ? [] : [{ role: 'assistant', content }];
  });
}
