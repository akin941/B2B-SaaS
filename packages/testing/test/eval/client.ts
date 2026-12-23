// A conversation client made of `fetch` alone: what the tests of the eval harness drive. No SDK.

export interface Block {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

export interface Reply {
  status: number;
  headers: Headers;
  content: Block[];
  stopReason: string | null;
  usage: Record<string, number>;
  error?: { type: string; message: string };
}

export interface RequestBody {
  model: string;
  max_tokens: number;
  stream?: boolean;
  system?: string;
  messages: { role: string; content: unknown }[];
  tools?: { name: string; input_schema: object }[];
}

export const MODEL = 'claude-haiku-5-5';

export const request = (more: Partial<RequestBody> = {}): RequestBody => ({
  model: MODEL,
  max_tokens: 1024,
  messages: [{ role: 'user', content: 'Hello' }],
  ...more,
});

export const tool = (name: string) => ({ name, input_schema: { type: 'object' } });

type Event = Record<string, unknown> & { type: string };

export const parseEvents = (text: string): Event[] =>
  text
    .split('\n\n')
    .filter((chunk) => chunk !== '')
    .map((chunk) => JSON.parse(chunk.slice(chunk.indexOf('\ndata: ') + 7)) as Event);

/** Puts a streamed message together as a client has to. */
function assemble(text: string): Pick<Reply, 'content' | 'stopReason' | 'usage'> {
  const content: Block[] = [];
  const partial: string[] = [];
  let stopReason: string | null = null;
  let usage: Record<string, number> = {};
  let ended = false;
  for (const event of parseEvents(text)) {
    const index = event['index'] as number;
    if (event.type === 'message_start') {
      usage = (event['message'] as { usage: Record<string, number> }).usage;
    } else if (event.type === 'content_block_start') {
      content[index] = { ...(event['content_block'] as Block) };
      partial[index] = '';
    } else if (event.type === 'content_block_delta') {
      const delta = event['delta'] as { text?: string; partial_json?: string };
      const block = content[index];
      if (block === undefined) throw new Error('A delta without a block');
      if (delta.text !== undefined) block.text = `${block.text ?? ''}${delta.text}`;
      partial[index] = `${partial[index] ?? ''}${delta.partial_json ?? ''}`;
    } else if (event.type === 'content_block_stop') {
      const block = content[index];
      if (block?.type === 'tool_use') {
        const raw = partial[index] ?? '';
        try {
          block.input = JSON.parse(raw);
        } catch {
          block.input = raw;
        }
      }
    } else if (event.type === 'message_delta') {
      stopReason = (event['delta'] as { stop_reason: string }).stop_reason;
      usage = { ...usage, ...(event['usage'] as Record<string, number>) };
    } else if (event.type === 'message_stop') {
      ended = true;
    }
  }
  if (!ended) throw new Error('The stream ended before the message did');
  return { content, stopReason, usage };
}

export async function send(
  baseUrl: string,
  body: RequestBody,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<Reply> {
  const response = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
  const text = await response.text();
  const base = { status: response.status, headers: response.headers };
  if (!response.ok) {
    const { error } = JSON.parse(text) as { error: { type: string; message: string } };
    return { ...base, content: [], stopReason: null, usage: {}, error };
  }
  if (response.headers.get('content-type') === 'text/event-stream') {
    return { ...base, ...assemble(text) };
  }
  const message = JSON.parse(text) as { content: Block[]; stop_reason: string; usage: never };
  return {
    ...base,
    content: message.content,
    stopReason: message.stop_reason,
    usage: message.usage,
  };
}

export interface Conversation {
  baseUrl: string;
  stream: boolean;
  prompt: string;
  system?: string;
  tools: Readonly<Record<string, (input: never) => Promise<unknown>>>;
  signal?: AbortSignal;
  onToken?: () => void;
}

/** Sends the whole conversation each time, runs the tools, retries a 429 or 500, returns the text. */
export async function converse(conversation: Conversation): Promise<string> {
  const { baseUrl, stream, prompt, system, tools, signal } = conversation;
  const messages: RequestBody['messages'] = [{ role: 'user', content: prompt }];
  let retries = 0;
  for (;;) {
    const reply = await send(
      baseUrl,
      request({
        stream,
        messages,
        tools: Object.keys(tools).map(tool),
        ...(system === undefined ? {} : { system }),
      }),
      {},
      signal,
    );
    if ((reply.status === 429 || reply.status === 500) && retries < 3) {
      retries += 1;
      continue;
    }
    if (reply.error !== undefined) throw new Error(`Model call failed: ${String(reply.status)}`);
    conversation.onToken?.();
    if (reply.stopReason !== 'tool_use') {
      return reply.content.map((block) => block.text ?? '').join('');
    }
    messages.push({ role: 'assistant', content: reply.content });
    const results = [];
    for (const block of reply.content.filter((b) => b.type === 'tool_use')) {
      const run = tools[block.name ?? ''];
      const outcome = run === undefined ? 'unknown tool' : await run(block.input as never);
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: JSON.stringify(outcome),
        ...(run === undefined ? { is_error: true } : {}),
      });
    }
    messages.push({ role: 'user', content: results });
  }
}
