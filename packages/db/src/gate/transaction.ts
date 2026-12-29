/**
 * The handle a tenant transaction gives out. It is a Kysely `Transaction` for building queries;
 * running them is ours, because the handle can be kept, and by then its connection may serve
 * another tenant.
 */
import {
  DefaultQueryExecutor,
  DummyDriver,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  Transaction,
  type AggregateFunctionNode,
  type CompiledQuery,
  type Dialect,
  type FunctionNode,
  type KyselyPlugin,
  type QueryId,
  type QueryResult,
  type RawNode,
  type RootOperationNode,
} from 'kysely';
import type pg from 'pg';
import { answerWithin, Unanswered } from './answer.ts';
import { TenantTxAbortedError, TenantTxClosedError, TenantTxRefusedError } from './errors.ts';
import { observed } from './unawaited.ts';

/** In no object: it only keeps one kind of handle from being passed for the other. */
declare const KIND: unique symbol;

/** Without tables (`{}`): a package names its own with `tx.$extendTables<ItsTables>()`. */
export type TenantTx = Transaction<object> & { readonly [KIND]?: 'tenant' };
/** The same as `app_auth`, before there is a tenant. */
export type AuthTx = Transaction<object> & { readonly [KIND]?: 'pre-login' };

/** One statement, whatever its text: the extended protocol refuses a second one. */
export function send(
  limitMs: number,
  client: pg.ClientBase,
  text: string,
  values: readonly unknown[] = [],
) {
  // Not in @types/pg.
  const query: pg.QueryConfig & { queryMode: 'extended' } = {
    text,
    values: [...values],
    queryMode: 'extended',
  };
  return answerWithin(limitMs, client, client.query<Record<string, unknown>>(query));
}

/**
 * Only data statements. `COMMIT` would end the transaction, and the tenant with it, under the
 * caller; `SET` could change the tenant or outlive the transaction; `DO`, `CALL` and `PREPARE`
 * could hide any of them. A leading comment is refused, not parsed.
 */
const ALLOWED = /^[\s(]*(select|insert|update|delete|merge|with|values)\b/i;
/**
 * What changes settings, or runs a query given as text, which could. The database refuses these to
 * the application roles (infra/compose/initdb/per-database/database.sql), and that is what protects the
 * tenant; here they fail earlier and with a better message. Whole names only, and an identifier
 * with Unicode escapes, which can spell any name.
 */
const FORBIDDEN =
  /(?<![\w$])(set_config|pg_settings|query_to_xml|query_to_xmlschema|query_to_xml_and_xmlschema|ts_stat|ts_rewrite|open_(?:tenant|user)_transaction)(?![\w$])|(?<![\w$])u&"/i;

const refusal = (message: string) => observed(new TenantTxRefusedError(message));

function assertAllowed(sql: string): void {
  if (!ALLOWED.test(sql)) {
    throw refusal(
      'A tenant transaction runs SELECT, INSERT, UPDATE, DELETE, MERGE, WITH and VALUES only',
    );
  }
  if (FORBIDDEN.test(sql)) {
    throw refusal('A tenant transaction does not change settings, nor run a query given as text');
  }
}

const FUNCTION_NAME = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;

/**
 * The words Kysely itself writes as raw text into a data statement: the parts of `sql.id`,
 * `sql.ref` and `sql.join`, a direction, a join without condition, the actions of a MERGE.
 */
const FIXED_WORDS = new Set(['', '.', 'asc', 'desc', 'true', 'delete', 'do nothing']);
/** Raw text that came from a template literal, after a plugin has copied the query around it. */
const templates = new WeakSet<readonly string[]>();

/** The text parts of a template literal carry the array `raw`; the text of `sql.raw` does not. */
const isTemplate = (fragments: readonly string[]): boolean =>
  Object.hasOwn(fragments, 'raw') || templates.has(fragments);

function rawFragments(node: unknown, found: (readonly string[])[] = []): (readonly string[])[] {
  if (typeof node !== 'object' || node === null) return found;
  // A value of the caller is a parameter, whatever it looks like.
  if ('kind' in node && (node.kind === 'ValueNode' || node.kind === 'PrimitiveValueListNode')) {
    return found;
  }
  if ('kind' in node && node.kind === 'RawNode') found.push((node as RawNode).sqlFragments);
  for (const part of Object.values(node)) rawFragments(part, found);
  return found;
}

/** Kysely writes a function's name and raw text into the SQL text as they are. */
class Compiler extends PostgresQueryCompiler {
  protected override visitRaw(node: RawNode): void {
    const { sqlFragments } = node;
    if (!isTemplate(sqlFragments) && !sqlFragments.every((word) => FIXED_WORDS.has(word))) {
      throw refusal('SQL text comes from a template literal of sql, never from sql.raw');
    }
    super.visitRaw(node);
  }

  protected override visitFunction(node: FunctionNode): void {
    assertFunctionName(node.func);
    super.visitFunction(node);
  }

  protected override visitAggregateFunction(node: AggregateFunctionNode): void {
    assertFunctionName(node.func);
    super.visitAggregateFunction(node);
  }
}

function assertFunctionName(name: string): void {
  if (!FUNCTION_NAME.test(name)) throw refusal('Not the name of a function');
}

const noConnection = {
  provideConnection: (): never => {
    throw refusal('The connection of a tenant transaction is not available');
  },
};

/** Compiled by an executor below, and not written by hand. */
const compiled = new WeakSet<CompiledQuery>();

class SessionExecutor extends DefaultQueryExecutor {
  readonly #session: Session;

  constructor(session: Session, plugins: readonly KyselyPlugin[] = []) {
    super(new Compiler(), new PostgresAdapter(), noConnection, [...plugins]);
    this.#session = session;
  }

  get session(): Session {
    return this.#session;
  }

  /** A plugin copies the text parts it is given: the copies are templates as far as these were. */
  override transformQuery<T extends RootOperationNode>(node: T, queryId: QueryId): T {
    if (this.plugins.length === 0) return node;
    const known = new Set(rawFragments(node).flatMap((parts) => (isTemplate(parts) ? parts : [])));
    const transformed = super.transformQuery(node, queryId);
    for (const parts of rawFragments(transformed)) {
      if (parts.every((part) => known.has(part) || FIXED_WORDS.has(part))) templates.add(parts);
    }
    return transformed;
  }

  override compileQuery(node: RootOperationNode, queryId: QueryId): CompiledQuery {
    const query = super.compileQuery(node, queryId);
    compiled.add(query);
    return query;
  }

  override async executeQuery<R>(
    query: CompiledQuery,
    options?: { signal?: AbortSignal },
  ): Promise<QueryResult<R>> {
    // It would abandon a query that is still running.
    if (options?.signal) throw refusal('An abort signal is not supported');
    if (!compiled.has(query)) {
      throw refusal('Only a query built by Kysely runs here, never SQL text');
    }
    let result: QueryResult<unknown> = await this.#session.run(query);
    for (const plugin of this.plugins) {
      const args = { queryId: query.queryId, result: result as never };
      result = await plugin.transformResult(args);
    }
    return result as QueryResult<R>;
  }

  override stream(): never {
    throw refusal('Streaming is not supported');
  }

  override withConnectionProvider(): never {
    return noConnection.provideConnection();
  }

  override withPlugin(plugin: KyselyPlugin): SessionExecutor {
    return new SessionExecutor(this.#session, [...this.plugins, plugin]);
  }

  override withPlugins(plugins: readonly KyselyPlugin[]): SessionExecutor {
    return new SessionExecutor(this.#session, [...this.plugins, ...plugins]);
  }

  override withPluginAtFront(plugin: KyselyPlugin): SessionExecutor {
    return new SessionExecutor(this.#session, [plugin, ...this.plugins]);
  }

  override withoutPlugins(): SessionExecutor {
    return new SessionExecutor(this.#session);
  }
}

/** The tenant context each open transaction of a tenant was opened with. */
const contexts = new WeakMap<Session, unknown>();

/** The session behind a handle, or behind any handle made of it. */
function sessionOf(tx: Transaction<object>): Session | undefined {
  const executor = tx.getExecutor();
  return executor instanceof SessionExecutor ? executor.session : undefined;
}

/** Called by `withTenantTx` alone, with the context it has just checked. */
export function openedFor(tx: Transaction<object>, context: object): void {
  const session = sessionOf(tx);
  if (session) contexts.set(session, context);
}

/**
 * Whether `tx` is an open tenant transaction that was opened with this very context object: not a
 * copy, not the context of another transaction.
 */
export function isOpenedWith(tx: TenantTx, context: object): boolean {
  const session = sessionOf(tx);
  // Registered first: a transaction that no tenant context opened is opened with none.
  return session?.isOpen === true && contexts.has(session) && contexts.get(session) === context;
}

const dialect: Dialect = {
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new DummyDriver(),
  createIntrospector: (db) => new PostgresIntrospector(db),
  createQueryCompiler: () => new Compiler(),
};

/** SQLSTATE of a cancelled statement, and how the server says that `statement_timeout` did it. */
const QUERY_CANCELED = '57014';
const BY_TIMEOUT = /due to statement timeout$/;
/** SQLSTATEs with which the server ends the session. */
const SESSION_ENDED: Readonly<Record<string, string>> = {
  '25P03': 'the callback ran no statement for longer than idleInTransactionTimeoutMs',
  '25P04': 'the transaction was open for longer than transactionTimeoutMs',
};
/** The driver's own errors, without a code, once the connection is gone. */
const CONNECTION_GONE = /^(Connection terminated|Client has encountered a connection error)/;

/** Whether the error ended the connection: silence, a broken socket, or a session the server ended. */
function isLoss(error: unknown): boolean {
  const { severity, syscall, message } = (error ?? {}) as Record<string, unknown>;
  return (
    error instanceof Unanswered ||
    severity === 'FATAL' ||
    severity === 'PANIC' ||
    // Only an error of the operating system has one, ECONNRESET for example.
    typeof syscall === 'string' ||
    (typeof message === 'string' && CONNECTION_GONE.test(message))
  );
}

/** What the server has against the statement, or a time limit it names; and not a lost connection. */
export function saidByServer(error: unknown): boolean {
  const { severity, code } = (error ?? {}) as { severity?: unknown; code?: unknown };
  return severity === 'ERROR' || (typeof code === 'string' && code in SESSION_ENDED);
}

/** What ended the connection, as far as is known; no cause is guessed. */
export function connectionClosed(cause: unknown): TenantTxAbortedError {
  const code = (cause as { code?: unknown } | null | undefined)?.code;
  let why = typeof code === 'string' ? SESSION_ENDED[code] : undefined;
  if (cause instanceof Unanswered) why = 'the server did not answer in time';
  return new TenantTxAbortedError(
    `The connection of the transaction was closed${why === undefined ? '' : `: ${why}`}`,
    { cause },
  );
}

/**
 * Our own error where a limit or a lost connection ended a statement; else the driver's. `cause` is
 * why the connection was lost, if that is known already.
 */
export function described(error: unknown, cause: unknown = error): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (code === QUERY_CANCELED) {
    const why = BY_TIMEOUT.test(text) ? ': it ran for longer than statementTimeoutMs' : '';
    return new TenantTxAbortedError(`A statement was cancelled${why}`, { cause: error });
  }
  if (typeof code === 'string' && code in SESSION_ENDED) return connectionClosed(error);
  if (isLoss(error)) return connectionClosed(cause);
  return error;
}

/**
 * Whether the server refused a COMMIT: only an ERROR says that nothing was committed. A FATAL ends
 * the session and can come after the commit, a pooler reports a server it lost with class 08, and
 * the driver's own errors know nothing. A server that writes its severities in another language is
 * not understood either, which is the safe mistake.
 */
export function commitRefused(error: unknown): boolean {
  const { severity, code } = (error ?? {}) as { severity?: unknown; code?: unknown };
  return severity === 'ERROR' && typeof code === 'string' && !code.startsWith('08');
}

const COUNTED = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);

/** One open transaction on one connection, from after its context is set until it settles. */
export class Session {
  readonly #client: pg.ClientBase;
  readonly #limitMs: () => number;
  readonly tx: Transaction<object>;
  #open = true;
  /** Settles, and never rejects, when the last query in line is done. */
  #last: Promise<void> | undefined;
  #failure: { readonly error: unknown } | undefined;
  #lost: { readonly cause: unknown } | undefined;
  #refusedAfterEnd = false;
  #committed = false;
  #running = 0;
  #idleSince = performance.now();

  /** `limitMs`: how long to wait for the answer to a statement that is sent now. */
  constructor(client: pg.ClientBase, limitMs: () => number) {
    this.#client = client;
    this.#limitMs = limitMs;
    this.tx = new Transaction<object>({
      config: { dialect },
      dialect,
      driver: new DummyDriver(),
      executor: new SessionExecutor(this),
    });
  }

  get isOpen(): boolean {
    return this.#open;
  }

  /**
   * The first statement that failed, wherever: one that the driver could not even send leaves the
   * transaction itself healthy, but not what the callback meant to do.
   */
  get failure(): { readonly error: unknown } | undefined {
    return this.#failure;
  }

  /** The connection is gone, and with it everything that was not committed. */
  get lost(): { readonly cause: unknown } | undefined {
    return this.#lost;
  }

  connectionLost(cause: unknown): void {
    this.#lost ??= { cause };
  }

  committed(): void {
    this.#committed = true;
  }

  /**
   * Something the callback started was failed by the gate or the server. Not a query sent after the
   * COMMIT: that is a mistake of its own, and must not excuse others that come after it.
   */
  get hasFailed(): boolean {
    const outrun = this.#refusedAfterEnd && !this.#committed;
    return this.#failure !== undefined || this.#lost !== undefined || outrun;
  }

  /** For how long no statement has been running, in milliseconds. */
  get idleFor(): number {
    return this.#running > 0 ? 0 : performance.now() - this.#idleSince;
  }

  /** Queries run one at a time, in the order they were started. */
  async run(query: CompiledQuery): Promise<QueryResult<unknown>> {
    this.#assertOpen();
    assertAllowed(query.sql);
    const before = this.#last;
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#last = promise;
    try {
      if (before) {
        await before;
        // The moment that counts is the one it is sent at.
        this.#assertOpen();
      }
      return await this.#send(query);
    } finally {
      if (this.#last === promise) this.#last = undefined;
      resolve(undefined);
    }
  }

  async #send(query: CompiledQuery): Promise<QueryResult<unknown>> {
    this.#running++;
    try {
      // The driver would only queue it, behind the statement that was never answered.
      if (this.#lost) throw connectionClosed(this.#lost.cause);
      const { command, rowCount, rows } = await send(
        this.#limitMs(),
        this.#client,
        query.sql,
        query.parameters,
      );
      return COUNTED.has(command) ? { rows, numAffectedRows: BigInt(rowCount ?? 0) } : { rows };
    } catch (error) {
      this.#failure ??= { error };
      if (error instanceof Unanswered) this.connectionLost(error);
      throw observed(described(error, this.#lost?.cause));
    } finally {
      this.#running--;
      this.#idleSince = performance.now();
    }
  }

  /** Nothing is sent from here on. Waits for a query that was, and tells if there was one. */
  async close(): Promise<{ pending: boolean }> {
    this.#open = false;
    const last = this.#last;
    await last;
    return { pending: last !== undefined };
  }

  #assertOpen(): void {
    if (!this.#open) {
      this.#refusedAfterEnd = true;
      throw observed(new TenantTxClosedError('The tenant transaction of this handle is over'));
    }
  }
}
