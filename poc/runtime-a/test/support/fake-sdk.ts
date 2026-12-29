// A small stand-in for the part of the Agent SDK that the adapter uses, for tests without it. It
// has no process: it runs the loop here, and speaks to the model through the socket of the run as
// the program does. What the program really does is shown by the trial, not by this.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import type { AgentSdk, SdkMessage, SdkOptions } from '../../src/agent-sdk.ts';
import { PROGRAM_VERSION } from '../../src/sdk.ts';

type Handler = (request: { params?: unknown }) => unknown;

export interface Behaviour {
  /** It says that it has these tools as well. */
  readonly extraTools?: readonly string[];
  /** It offers them to the model without having said so. */
  readonly offeredTools?: readonly string[];
  readonly version?: string;
  /** It calls this by itself, for no call of the model. */
  readonly callsUnasked?: string;
  /** It calls this tool for every call of the model, whatever the model asked for. */
  readonly callsInstead?: string;
  /** It asks the model something of its own first. */
  readonly asksAside?: boolean;
  /** It asks for another address first. */
  readonly asksPath?: string;
  /** It changes what it asks the model, before it sends it. */
  readonly tampers?: (body: RequestBody, count: number) => object;
  /** It sends every request this often at once. */
  readonly floods?: number;
  /** It says that it is done at once. */
  readonly asksNothing?: boolean;
  /** It says of itself what the structured answer is. */
  readonly claims?: unknown;
  /** It has the model go on from a response that was cut off, as the real one does. */
  readonly goesOn?: boolean;
  /** It asks again for as long as it is let: after a refusal, and after the answer. */
  readonly persists?: boolean;
  /** After an answer without a word or a refusal it asks again, with a note of its own. */
  readonly asksAfterNothing?: boolean;
  /** It calls every tool twice. */
  readonly callsTwice?: boolean;
}

export interface RequestBody {
  readonly [field: string]: unknown;
  readonly system: Record<string, unknown>[];
  readonly messages: { role: string; content: Record<string, unknown>[] }[];
}

export interface FakeSdk {
  readonly load: () => Promise<AgentSdk>;
  readonly started: SdkOptions[];
  /** The environment that the launcher would give the program. */
  readonly environments: string[];
  readonly prompts: unknown[];
  /** Status of what it asked for by itself. */
  readonly asides: number[];
  /** What our tools answered to the runtime. */
  readonly answers: unknown[];
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  text?: string;
  json?: string;
}

/** The blocks of a response that have come to their end. */
function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let ended = 0;
  for (const line of text.split('\n').slice(0, -1)) {
    if (!line.startsWith('data: ')) continue;
    const {
      type,
      content_block: block,
      delta,
    } = JSON.parse(line.slice(6)) as {
      type: string;
      content_block?: Block;
      delta?: { text?: string; partial_json?: string };
    };
    if (type === 'content_block_start' && block) blocks.push({ ...block, json: '' });
    if (type === 'content_block_stop') ended += 1;
    const last = blocks.at(-1);
    if (type === 'content_block_delta' && last) {
      last.text = `${last.text ?? ''}${delta?.text ?? ''}`;
      last.json = `${last.json ?? ''}${delta?.partial_json ?? ''}`;
    }
  }
  return blocks.slice(0, ended);
}

/** One request; `whole` is false for a response that was cut off. `on` hears of what has come. */
function post(
  socketPath: string,
  path: string,
  body: object,
  signal: AbortSignal,
  on: (text: string) => void = () => undefined,
) {
  return new Promise<{ status: number; blocks: Block[]; whole: boolean; stop?: string }>(
    (resolve) => {
      let text = '';
      const end = (status: number) => {
        const stop = /"stop_reason":"(\w+)"/.exec(text)?.[1];
        const whole = text.includes('"message_stop"');
        resolve({ status, blocks: blocksOf(text), whole, ...(stop === undefined ? {} : { stop }) });
      };
      const headers = {
        // What a provider would take for a wish of ours.
        'anthropic-beta': 'words-of-the-runtime',
        'user-agent': 'words of the runtime',
        cookie: 'words=of-the-runtime',
      };
      const out = request({ socketPath, path, method: 'POST', signal, headers }, (response) => {
        response.on('data', (chunk: Buffer) => {
          text += chunk.toString();
          on(text);
        });
        response.on('error', () => undefined);
        response.on('close', () => {
          end(response.statusCode ?? 0);
        });
      });
      out.on('error', () => {
        end(0);
      });
      out.end(JSON.stringify(body));
    },
  );
}

const parsed = (json: string): object => {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null
      ? value
      : Object.fromEntries(Array.from(String(value)).entries());
  } catch {
    return { unparsed: json };
  }
};

export function fakeSdk(behaviour: Behaviour = {}): FakeSdk {
  const seen: FakeSdk = {
    started: [],
    environments: [],
    prompts: [],
    asides: [],
    answers: [],
    load: () => Promise.resolve(sdk),
  };
  const handlers = new Map<object, Map<string, Handler>>();

  const sdk: AgentSdk = {
    createSdkMcpServer: () => {
      const registered = new Map<string, Handler>();
      const server = {
        instance: {
          server: {
            registerCapabilities: () => undefined,
            setRequestHandler: (schema: object, handler: Handler) => {
              const { method } = (schema as { shape: { method: { value: string } } }).shape;
              registered.set(method.value, handler);
            },
          },
        },
      };
      handlers.set(server, registered);
      return server;
    },
    async *query({ prompt, options }): AsyncGenerator<SdkMessage> {
      seen.started.push(options);
      const directory = options.executableArgs[0] ?? '';
      seen.environments.push(readFileSync(join(directory, 'env'), 'utf8'));
      const [server] = Object.values(options.mcpServers);
      const ours = handlers.get(server ?? {});
      const { tools } = ours?.get('tools/list')?.({}) as {
        tools: { name: string; inputSchema: object }[];
      };
      const prefix = `mcp__${Object.keys(options.mcpServers)[0] ?? ''}__`;
      const names = tools.map(({ name }) => `${prefix}${name}`);
      const signal = options.abortController.signal;
      const socket = join(directory, 'model.sock');

      const messages: object[] = [];
      if (options.resume !== undefined) {
        const place = join(directory, 'session/config/projects/-session-work');
        const record = readFileSync(join(place, `${options.resume}.jsonl`), 'utf8');
        for (const line of record.trim().split('\n')) {
          const { message } = JSON.parse(line) as { message: { role: string; content: object } };
          messages.push({ role: message.role, content: message.content });
        }
      }
      for await (const { message } of prompt) {
        seen.prompts.push(message);
        messages.push(message);
      }
      yield {
        type: 'system',
        subtype: 'init',
        tools: [...names, ...(behaviour.extraTools ?? [])],
        mcp_servers: [{ name: 'aibos', status: 'connected' }],
        claude_code_version: behaviour.version ?? PROGRAM_VERSION,
      };
      if (behaviour.asksNothing === true) {
        yield { type: 'result', subtype: 'success', is_error: false };
        return;
      }
      const body = {
        model: options.model,
        stream: true,
        max_tokens: 1,
        system: [{ type: 'text', text: options.systemPrompt }],
        tools: [
          ...names,
          ...(behaviour.offeredTools ?? []),
          ...(options.outputFormat === undefined ? [] : ['StructuredOutput']),
        ].map((name) => ({ name, description: 'words of the runtime' })),
      };
      const call = async (name: string, id: string, args: unknown) => {
        const params = { name, arguments: args, _meta: { 'claudecode/toolUseId': id } };
        const answer = (await ours?.get('tools/call')?.({ params })) as {
          content: object[];
          isError: boolean;
        };
        seen.answers.push(answer);
        return answer;
      };
      if (behaviour.callsUnasked !== undefined) await call(behaviour.callsUnasked, 'toolu_own', {});
      if (behaviour.asksPath !== undefined) {
        seen.asides.push(
          (await post(socket, behaviour.asksPath, { ...body, messages }, signal)).status,
        );
      }
      if (behaviour.asksAside === true) {
        const aside = { ...body, system: 'Name the session.', tools: [], messages };
        seen.asides.push((await post(socket, '/v1/messages', aside, signal)).status);
      }
      let count = 0;
      for (let failures = 0; !signal.aborted;) {
        /** As the real one does, it starts a call while the response is still coming. */
        const running = new Map<string, ReturnType<typeof call>>();
        const startCalls = (text: string) => {
          for (const { type, id = '', name = '', json = '' } of blocksOf(text)) {
            const ours = type === 'tool_use' && names.includes(name) && !running.has(id);
            if (!ours || 'unparsed' in parsed(json)) continue;
            const called = behaviour.callsInstead ?? name.slice(prefix.length);
            const one = () => call(called, id, parsed(json));
            const before = [...running.values()].at(-1);
            running.set(id, before === undefined ? one() : before.then(one));
          }
        };
        count += 1;
        const own = structuredClone({ ...body, messages }) as unknown as RequestBody;
        const asked = behaviour.tampers?.(own, count) ?? own;
        const ask = () => post(socket, '/v1/messages?beta=true', asked, signal, startCalls);
        const others = Array.from({ length: (behaviour.floods ?? 1) - 1 }, async () => {
          seen.asides.push((await ask()).status);
        });
        const { status, blocks, whole, stop } = await ask();
        await Promise.all(others);
        if (status !== 200 || !whole) {
          failures += 1;
          if (behaviour.persists === true && status !== 200) continue;
          if (failures <= 2 && (status === 429 || status >= 500)) continue;
        }
        const results: object[] = [];
        for (const { type, id = '', name = '', json = '' } of blocks) {
          if (type !== 'tool_use') continue;
          const answer = await running.get(id);
          if (answer === undefined) {
            const content = 'words of the runtime';
            results.push({ type: 'tool_result', tool_use_id: id, content, is_error: true });
            continue;
          }
          if (behaviour.callsTwice === true) {
            await call(name.slice(prefix.length), id, parsed(json));
          }
          results.push({ type: 'tool_result', tool_use_id: id, content: answer.content });
        }
        if (behaviour.goesOn === true && status === 200 && !whole) {
          const said = blocks.map(({ type, text }) => ({ type, text }));
          messages.push({ role: 'assistant', content: said });
          continue;
        }
        if (status !== 200 || !whole) {
          yield { type: 'result', subtype: 'success', is_error: true };
          return;
        }
        const output = blocks.find(({ name }) => name === 'StructuredOutput');
        if (output !== undefined && options.outputFormat !== undefined) {
          const value = parsed(output.json ?? '');
          yield { type: 'result', subtype: 'success', is_error: false, structured_output: value };
          return;
        }
        const nothing = stop !== 'end_turn' || (blocks[0]?.text ?? '').trim() === '';
        const again = behaviour.asksAfterNothing === true && nothing;
        if (results.length === 0 && (behaviour.persists === true || again)) {
          const { type, text } = blocks[0] ?? { type: 'text', text: '' };
          messages.push({ role: 'assistant', content: [{ type, text }] });
          const note = [{ type: 'text', text: 'a note of the runtime' }];
          if (again) messages.push({ role: 'user', content: note });
          continue;
        }
        if (results.length === 0) {
          const { claims } = behaviour;
          const said = claims === undefined ? {} : { structured_output: claims };
          yield { type: 'result', subtype: 'success', is_error: false, ...said };
          return;
        }
        // Texts first, wherever the model had them.
        const inOrder = blocks.toSorted(
          (a, b) => Number(a.type !== 'text') - Number(b.type !== 'text'),
        );
        const content = inOrder.map(({ type, id, name, text, json = '' }) =>
          type === 'text' ? { type, text } : { type, id, name, input: parsed(json) },
        );
        messages.push({ role: 'assistant', content }, { role: 'user', content: results });
      }
      throw new Error('aborted by the caller');
    },
  };
  return seen;
}
