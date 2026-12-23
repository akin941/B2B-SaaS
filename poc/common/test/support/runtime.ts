// A small runtime behind the port, for the tests of this package: non-streamed Messages requests,
// one tool at a time, until the model answers with text.
import type {
  AgentRuntime,
  Message,
  RunEvent,
  RunSpec,
  ToolHandle,
  ToolOutcome,
} from '@aibos/ai-ports';
import type { ToolExecutor } from '../../src/tools/executor.ts';

interface Block {
  type: 'text' | 'tool_use';
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

const wire = (message: Message): object => {
  if (message.role === 'user') return { role: 'user', content: message.text };
  if (message.role === 'tool') {
    return {
      role: 'user',
      content: message.results.map((result) => ({
        type: 'tool_result',
        tool_use_id: result.callId,
        content: JSON.stringify(result.outcome),
      })),
    };
  }
  return {
    role: 'assistant',
    content: [
      ...(message.text === '' ? [] : [{ type: 'text', text: message.text }]),
      ...(message.toolCalls ?? []).map((call) => ({
        type: 'tool_use',
        id: call.callId,
        name: call.name,
        input: call.args,
      })),
    ],
  };
};

/** `unknown` records a call of a name that no handle has. */
export function testRuntime(baseUrl: string, unknown: ToolExecutor): AgentRuntime {
  return {
    capabilities: () => ({
      parallelToolCalls: false,
      compaction: false,
      subagents: false,
      structuredOutput: false,
      documentInput: false,
    }),
    async *run(
      spec: RunSpec,
      tools: readonly ToolHandle[],
      signal: AbortSignal,
    ): AsyncIterable<RunEvent> {
      const messages: Message[] = [...spec.messages];
      for (let step = 0; step < spec.limits.maxSteps; step++) {
        if (signal.aborted) {
          yield { type: 'done', reason: 'cancelled' };
          return;
        }
        // An abort during the request rejects it: that is a cancellation, not an error.
        const response = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal,
          body: JSON.stringify({
            model: spec.modelProfile,
            max_tokens: 1000,
            system: spec.instructions,
            messages: messages.map(wire),
            tools: tools.map((tool) => ({ name: tool.name, input_schema: tool.inputSchema })),
          }),
        }).catch((error: unknown) => {
          if (signal.aborted) return undefined;
          throw error;
        });
        if (response === undefined) {
          yield { type: 'done', reason: 'cancelled' };
          return;
        }
        if (!response.ok) {
          yield { type: 'error', message: 'model request failed', retryable: false };
          return;
        }
        const { content, usage } = (await response.json()) as {
          content: Block[];
          usage: Record<string, number>;
        };
        yield {
          type: 'usage',
          inputTokens: usage['input_tokens'] ?? 0,
          outputTokens: usage['output_tokens'] ?? 0,
          cachedInputTokens: usage['cache_read_input_tokens'] ?? 0,
        };
        const text = content.map((block) => block.text ?? '').join('');
        if (text !== '') yield { type: 'text', text };
        const toolCalls = content
          .filter((block) => block.type === 'tool_use')
          .map((block) => ({
            callId: block.id ?? '',
            name: block.name ?? '',
            args: block.input,
          }));
        if (toolCalls.length === 0) {
          yield { type: 'done', reason: 'completed' };
          return;
        }
        const results: { callId: string; name: string; outcome: ToolOutcome }[] = [];
        for (const call of toolCalls) {
          yield { type: 'toolCallRequested', ...call };
          const handle = tools.find((tool) => tool.name === call.name);
          // A name with no handle is still recorded, by the host's executor.
          const outcome = await (handle === undefined
            ? unknown.call(call.name, call, signal)
            : handle.invoke(call, signal));
          results.push({ callId: call.callId, name: call.name, outcome });
          yield { type: 'toolResult', callId: call.callId, name: call.name, outcome };
        }
        const added: Message[] = [
          { role: 'assistant', text, toolCalls },
          { role: 'tool', results },
        ];
        messages.push(...added);
        yield { type: 'checkpoint', messages: added };
      }
      yield { type: 'done', reason: 'limit' };
    },
  };
}
