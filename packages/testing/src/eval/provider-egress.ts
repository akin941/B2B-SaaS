import { Socket } from 'node:net';

/** Hosts of model providers; a subdomain counts as the host. */
const PROVIDER_HOSTS = [
  'anthropic.com',
  'claude.ai',
  'claude.com',
  'openai.com',
  'openai.azure.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'mistral.ai',
  'cohere.ai',
  'cohere.com',
  'groq.com',
  'together.xyz',
  'fireworks.ai',
  'deepseek.com',
  'x.ai',
];
/** Hosts with a region in the middle of the name. */
const PROVIDER_PATTERNS = [
  /^bedrock[a-z-]*\.[a-z0-9-]+\.amazonaws\.com$/,
  /^[a-z0-9-]+-aiplatform\.googleapis\.com$/,
];

export function isProviderHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return (
    PROVIDER_HOSTS.some((known) => name === known || name.endsWith(`.${known}`)) ||
    PROVIDER_PATTERNS.some((pattern) => pattern.test(name))
  );
}

export class ProviderEgressError extends Error {
  override readonly name = 'ProviderEgressError';
}

export interface EgressGuard {
  /** Host of every connection this process has tried to open since the guard started. */
  connections(): readonly string[];
  /** Ends the interception and throws if a provider host was contacted. */
  release(): void;
}

/** `connect(options)`, `connect(port, host)`, `connect(path)`, or what `net.connect` passes on. */
function hostOf(args: readonly unknown[]): string {
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === 'object' && first !== null) {
    const { host, path } = first as { host?: unknown; path?: unknown };
    if (typeof path === 'string') return path;
    return typeof host === 'string' && host !== '' ? host : 'localhost';
  }
  if (typeof first === 'string' && Number.isNaN(Number(first))) return first;
  return typeof second === 'string' ? second : 'localhost';
}

/**
 * For tests: intercepts the outgoing TCP connections of this process. A connection to a provider
 * host fails before its name is looked up, so no packet leaves; `release()` then throws, also when
 * the caller swallowed the failure. `extraHosts` adds names, for the guard's own tests.
 *
 * What it does not see: child processes (arm A's is restricted in P-06) and worker threads; a
 * connection through an HTTP proxy, which names the proxy and not the provider; a provider
 * reached by IP address; TLS over a socket that already exists; UDP.
 */
export function assertNoProviderEgress(
  options: { extraHosts?: readonly string[] } = {},
): EgressGuard {
  const hosts: string[] = [];
  const contacted: string[] = [];
  const extra = new Set(options.extraHosts);
  // Read as a property, not called here: it is put back, or applied to the socket it came for.
  const original = Reflect.get(Socket.prototype, 'connect') as (
    this: Socket,
    ...args: unknown[]
  ) => Socket;
  const intercept = function (this: Socket, ...args: unknown[]): Socket {
    const host = hostOf(args);
    hosts.push(host);
    if (!isProviderHost(host) && !extra.has(host)) return original.apply(this, args);
    contacted.push(host);
    process.nextTick(() => {
      this.destroy(new ProviderEgressError(`A test tried to reach a model provider: ${host}`));
    });
    return this;
  };
  Reflect.set(Socket.prototype, 'connect', intercept);
  return {
    connections: () => [...hosts],
    release() {
      if (Reflect.get(Socket.prototype, 'connect') !== intercept) {
        throw new Error('The guard is not the one in place: release guards in reverse order');
      }
      Reflect.set(Socket.prototype, 'connect', original);
      if (contacted.length > 0) {
        throw new ProviderEgressError(`Provider hosts contacted: ${contacted.join(', ')}`);
      }
    },
  };
}
