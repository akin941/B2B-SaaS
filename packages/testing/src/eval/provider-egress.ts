import { createHook } from 'node:async_hooks';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import dns from 'node:dns';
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
 * `fetch` keeps connections open, and a request on one opens no socket the guard would see. So the
 * guard gives the process a new default dispatcher of the same kind, and puts the old one back.
 */
function freshDispatcher(): () => void {
  const [current, legacy] = [2, 1].map((n) => Symbol.for(`undici.globalDispatcher.${String(n)}`));
  if (current === undefined || legacy === undefined) throw new Error('No dispatcher symbol');
  new Headers(); // Loads undici, which sets the two; reading `fetch` alone does not.
  type Dispatcher = { close(): Promise<void> };
  const before = Reflect.get(globalThis, current) as Dispatcher | undefined;
  const beforeLegacy = Reflect.get(globalThis, legacy) as object | undefined;
  if (before === undefined || beforeLegacy === undefined) {
    throw new Error('The default dispatcher of fetch was not found: pooled requests would pass');
  }
  const fresh = new (before.constructor as new () => Dispatcher)();
  const Wrapper = beforeLegacy.constructor as new (dispatcher: Dispatcher) => object;
  Reflect.set(globalThis, current, fresh);
  Reflect.set(globalThis, legacy, new Wrapper(fresh));
  return () => {
    Reflect.set(globalThis, current, before);
    Reflect.set(globalThis, legacy, beforeLegacy);
    void fresh.close();
  };
}

/**
 * For tests: fails what this process sends to a model provider, and `release()` then throws, also
 * when the caller swallowed the failure. `extraHosts` adds names, for the guard's own tests.
 *
 * Covered, in this thread:
 * - `net` and `tls` connects, so every client that opens a socket: stopped before the name is
 *   looked up, so no packet leaves;
 * - `fetch` on the default dispatcher: it gets a new one, so no connection from before is reused;
 * - `http.request` and `https.request`, with any agent, also over a connection kept alive from
 *   before: stopped when the request is made;
 * - DNS, stopped: `lookup` called as a property of the default export of `node:dns` or
 *   `node:dns/promises` (`dns.lookup`, `dns.promises.lookup`);
 * - DNS, NOT stopped but failing `release()`, whether or not the query succeeds: every other
 *   `lookup` or `resolve*` of a listed host, so one imported by name (before or after the guard),
 *   one read off the namespace of `import('node:dns')`, any `resolve*`, and any `Resolver`. The
 *   query itself goes to the system's resolver. Reverse lookups of an address are not looked at.
 *
 * Not covered: child processes (arm A's is restricted in P-06) and worker threads; a host that is
 * not listed, a provider's IP address among them; a connection through an HTTP proxy, which names
 * the proxy; a dispatcher of the caller's own, filled before the guard; TLS over a socket that
 * already exists; UDP.
 */
export function assertNoProviderEgress(
  options: { extraHosts?: readonly string[] } = {},
): EgressGuard {
  const hosts: string[] = [];
  const contacted = new Set<string>();
  const extra = new Set(options.extraHosts);
  const listed = (host: string) => isProviderHost(host) || extra.has(host);
  const stopped = (host: string) => {
    contacted.add(host);
    return new ProviderEgressError(`A test tried to reach a model provider: ${host}`);
  };

  // First: should it throw, nothing has been intercepted yet.
  const restoreDispatcher = freshDispatcher();

  // Read as a property, not called here: it is put back, or applied to the socket it came for.
  const original = Reflect.get(Socket.prototype, 'connect') as (
    this: Socket,
    ...args: unknown[]
  ) => Socket;
  const intercept = function (this: Socket, ...args: unknown[]): Socket {
    const host = hostOf(args);
    hosts.push(host);
    if (!listed(host)) return original.apply(this, args);
    const error = stopped(host);
    process.nextTick(() => {
      this.destroy(error);
    });
    return this;
  };
  Reflect.set(Socket.prototype, 'connect', intercept);

  // Published inside `http.request`, before anything is written, on a kept-alive socket too.
  const onRequest = (message: unknown) => {
    const { request } = message as { request: { host: string; destroy(error: Error): void } };
    if (!listed(request.host)) return;
    hosts.push(request.host);
    request.destroy(stopped(request.host));
  };
  subscribe('http.client.request.created', onRequest);

  const lookup = dns.lookup;
  dns.lookup = new Proxy(lookup, {
    apply(target, self, args: unknown[]) {
      const [host] = args;
      if (typeof host !== 'string' || !listed(host))
        return Reflect.apply(target, self, args) as unknown;
      const callback = args.at(-1) as (error: Error) => void;
      process.nextTick(callback, stopped(host));
      return {};
    },
  });
  const lookupPromise = dns.promises.lookup;
  dns.promises.lookup = new Proxy(lookupPromise, {
    apply(target, self, args: unknown[]) {
      const [host] = args;
      if (typeof host !== 'string' || !listed(host))
        return Reflect.apply(target, self, args) as unknown;
      return Promise.reject(stopped(host));
    },
  });
  // Every DNS request of this thread, by whatever binding it was made and whether or not it
  // succeeds. Node sets `hostname` on the request object after creating it, so it is read later.
  const queries: { hostname?: unknown }[] = [];
  const hook = createHook({
    init(_id, type, _trigger, resource) {
      if (type === 'GETADDRINFOREQWRAP' || type === 'QUERYWRAP') queries.push(resource);
    },
  }).enable();

  let released = false;
  return {
    connections: () => [...hosts],
    release() {
      if (released) throw new Error('The guard is already released');
      if (Reflect.get(Socket.prototype, 'connect') !== intercept) {
        throw new Error('The guard is not the one in place: release guards in reverse order');
      }
      released = true;
      Reflect.set(Socket.prototype, 'connect', original);
      restoreDispatcher();
      unsubscribe('http.client.request.created', onRequest);
      dns.lookup = lookup;
      dns.promises.lookup = lookupPromise;
      hook.disable();
      for (const { hostname } of queries) {
        if (typeof hostname === 'string' && listed(hostname)) contacted.add(hostname);
      }
      if (contacted.size > 0) {
        throw new ProviderEgressError(`Provider hosts contacted: ${[...contacted].join(', ')}`);
      }
    },
  };
}
