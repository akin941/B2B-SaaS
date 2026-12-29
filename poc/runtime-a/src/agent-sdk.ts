// The part of the Agent SDK that the adapter uses, in our own words. Written from what it was seen to
// do: nothing here is copied from it.

export interface UserMessage {
  readonly type: 'user';
  readonly parent_tool_use_id: null;
  readonly message: { readonly role: 'user'; readonly content: readonly object[] };
}

/** Of the many messages of a session, the fields that are read. */
export interface SdkMessage {
  readonly type: string;
  readonly subtype?: string;
  /** In the `init` message: what the session was started with. */
  readonly tools?: readonly string[];
  readonly mcp_servers?: readonly { readonly name: string; readonly status: string }[];
  readonly claude_code_version?: string;
  /** In the `result` message. */
  readonly is_error?: boolean;
  readonly structured_output?: unknown;
}

export interface SdkOptions {
  readonly abortController: AbortController;
  readonly cwd: string;
  /** Replaces the environment, says the SDK. The launcher does not rely on it. */
  readonly env: Readonly<Record<string, string>>;
  readonly pathToClaudeCodeExecutable: string;
  readonly executableArgs: readonly string[];
  readonly model: string;
  readonly systemPrompt: string;
  readonly tools: readonly string[] | { readonly type: 'preset'; readonly preset: 'claude_code' };
  readonly mcpServers: Readonly<Record<string, McpServer>>;
  readonly strictMcpConfig: boolean;
  readonly allowedTools: readonly string[];
  readonly permissionMode: 'dontAsk' | 'bypassPermissions';
  readonly allowDangerouslySkipPermissions?: boolean;
  readonly settingSources: readonly string[];
  readonly skills: readonly string[];
  readonly plugins: readonly never[];
  readonly persistSession: boolean;
  readonly verbatimPrompts: boolean;
  readonly resume?: string;
  readonly outputFormat?: { readonly type: 'json_schema'; readonly schema: object };
}

/** A request handler of the MCP library that the SDK has built in; the schema names the method. */
type SetRequestHandler = (
  schema: object,
  handler: (request: { params?: unknown }) => unknown,
) => void;

export interface McpServer {
  readonly instance: {
    readonly server: {
      registerCapabilities(capabilities: object): void;
      readonly setRequestHandler: SetRequestHandler;
    };
  };
}

export interface AgentSdk {
  query(given: {
    prompt: AsyncIterable<UserMessage>;
    options: SdkOptions;
  }): AsyncIterable<SdkMessage>;
  createSdkMcpServer(given: { name: string; version: string; tools: readonly never[] }): McpServer;
}
