// The fake model speaks the names of the scenarios, which have dots; a provider takes and says only
// names without. This transport stands between the two, so that the adapter talks as it would to a
// provider: it refuses a dotted name in a request, gives the fake its own names, and renames what
// the fake calls. It also keeps what was sent.
const PROVIDER_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * The names of an arm on the wire. Written beside its driver and not taken from the adapter: a
 * wrong mapping there must show.
 */
export interface Names {
  toScript(wire: string): string;
  toWire(script: string): string;
}

interface Block {
  type?: string;
  name?: string;
}

export interface Sent {
  readonly url: string;
  readonly headers: Headers;
  /** As the adapter wrote it, before any renaming. */
  readonly body: {
    model: string;
    max_tokens: number;
    system?: unknown;
    tools?: { name: string; input_schema?: unknown }[];
    messages: { role: string; content: string | (Block & Record<string, unknown>)[] }[];
  };
}

function scriptNames(body: Sent['body'], names: Names): Sent['body'] {
  const renamed = structuredClone(body);
  const named: Block[] = [
    ...(renamed.tools ?? []),
    ...renamed.messages.flatMap((message) =>
      typeof message.content === 'string'
        ? []
        : message.content.filter((block) => block.type === 'tool_use'),
    ),
  ];
  for (const one of named) {
    const name = one.name ?? '';
    if (!PROVIDER_NAME.test(name)) throw new Error(`a provider refuses the tool name ${name}`);
    one.name = names.toScript(name);
  }
  return renamed;
}

/** One line of the event stream. */
function wireLine(line: string, names: Names): string {
  if (!line.startsWith('data: ')) return line;
  const data = JSON.parse(line.slice('data: '.length)) as { content_block?: Block };
  if (data.content_block?.type !== 'tool_use') return line;
  data.content_block.name = names.toWire(data.content_block.name ?? '');
  return `data: ${JSON.stringify(data)}`;
}

function wireEvents(names: Names): TransformStream<string, string> {
  let rest = '';
  return new TransformStream({
    transform(chunk, controller) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) controller.enqueue(`${wireLine(line, names)}\n`);
    },
    flush(controller) {
      if (rest !== '') controller.enqueue(rest);
    },
  });
}

/** In small pieces with a pause after each, as a model streams: the fake one sends all at once. */
const inPieces = () =>
  new TransformStream<string, string>({
    async transform(chunk, controller) {
      for (let at = 0; at < chunk.length; at += PIECE) {
        controller.enqueue(chunk.slice(at, at + PIECE));
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    },
  });
const PIECE = 16;

export interface Wire {
  readonly fetch: typeof fetch;
  readonly sent: Sent[];
}

export function wire(names: Names, slowly = false): Wire {
  const sent: Sent[] = [];
  return {
    sent,
    async fetch(input, init) {
      const url = input instanceof Request ? input.url : String(input);
      const body = JSON.parse(init?.body as string) as Sent['body'];
      sent.push({ url, headers: new Headers(init?.headers), body });
      const response = await fetch(url, {
        ...init,
        body: JSON.stringify(scriptNames(body, names)),
      });
      if (!response.ok || response.body === null) return response;
      const renamed = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(wireEvents(names));
      const sending = (slowly ? renamed.pipeThrough(inPieces()) : renamed).pipeThrough(
        new TextEncoderStream(),
      );
      return new Response(sending, { status: response.status, headers: response.headers });
    },
  };
}
