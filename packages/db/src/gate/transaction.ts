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
  type RootOperationNode,
} from 'kysely';
import type pg from 'pg';
import { TenantTxClosedError, TenantTxRefusedError } from './errors.ts';

/** Without tables (`{}`): a package names its own with `tx.$extendTables<ItsTables>()`. */
export type TenantTx = Transaction<object>;

/** One statement, whatever its text: the extended protocol refuses a second one. */
export function send(client: pg.ClientBase, text: string, values: readonly unknown[] = []) {
  // Not in @types/pg.
  const query: pg.QueryConfig & { queryMode: 'extended' } = {
    text,
    values: [...values],
    queryMode: 'extended',
  };
  return client.query<Record<string, unknown>>(query);
}

/**
 * Only data statements. `COMMIT` would end the transaction, and the tenant with it, under the
 * caller; `SET` and `set_config` could change the tenant or outlive the transaction; `DO`, `CALL`
 * and `PREPARE` could hide any of them. A leading comment is refused, not parsed. This stops
 * mistakes and stacked statements; it is no sandbox for hostile SQL.
 */
const ALLOWED = /^[\s(]*(select|insert|update|delete|merge|with|values)\b/i;
/** Also in its other spelling, an identifier with Unicode escapes. */
const FORBIDDEN = /set_config|u&"/i;

function assertAllowed(sql: string): void {
  if (!ALLOWED.test(sql)) {
    throw new TenantTxRefusedError(
      'A tenant transaction runs SELECT, INSERT, UPDATE, DELETE, MERGE, WITH and VALUES only',
    );
  }
  if (FORBIDDEN.test(sql)) {
    throw new TenantTxRefusedError('A tenant transaction does not change settings');
  }
}

const FUNCTION_NAME = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;

/** Kysely writes a function's name into the SQL text as it is. */
class Compiler extends PostgresQueryCompiler {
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
  if (!FUNCTION_NAME.test(name)) throw new TenantTxRefusedError('Not the name of a function');
}

const noConnection = {
  provideConnection: (): never => {
    throw new TenantTxRefusedError('The connection of a tenant transaction is not available');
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
    if (options?.signal) throw new TenantTxRefusedError('An abort signal is not supported');
    if (!compiled.has(query)) {
      throw new TenantTxRefusedError('Only a query built by Kysely runs here, never SQL text');
    }
    let result: QueryResult<unknown> = await this.#session.run(query);
    for (const plugin of this.plugins) {
      const args = { queryId: query.queryId, result: result as never };
      result = await plugin.transformResult(args);
    }
    return result as QueryResult<R>;
  }

  override stream(): never {
    throw new TenantTxRefusedError('Streaming is not supported');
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

const dialect: Dialect = {
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new DummyDriver(),
  createIntrospector: (db) => new PostgresIntrospector(db),
  createQueryCompiler: () => new Compiler(),
};

const COUNTED = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);

/** One open transaction on one connection, from after its context is set until it settles. */
export class Session {
  readonly #client: pg.ClientBase;
  readonly tx: TenantTx;
  #open = true;
  /** Settles, and never rejects, when the last query in line is done. */
  #last: Promise<void> | undefined;
  #failure: unknown;

  constructor(client: pg.ClientBase) {
    this.#client = client;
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

  /** The first error a statement got, for the message about a hidden one. */
  get failure(): unknown {
    return this.#failure;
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
      const { command, rowCount, rows } = await send(this.#client, query.sql, query.parameters);
      return COUNTED.has(command) ? { rows, numAffectedRows: BigInt(rowCount ?? 0) } : { rows };
    } catch (error) {
      this.#failure ??= error;
      throw error;
    } finally {
      if (this.#last === promise) this.#last = undefined;
      resolve(undefined);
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
      throw new TenantTxClosedError('The tenant transaction of this handle is over');
    }
  }
}
