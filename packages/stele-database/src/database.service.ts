import { AsyncLocalStorage } from "node:async_hooks";
import { ConfigService, type Inject, Probe, Service } from "stele-core";
import { QueryBuilder } from "./query-builder";
import { BunSqlAdapter } from "./bun-sql.adapter";
import type {
  DatabaseAdapter,
  DatabaseConnection,
  DatabaseExecutor,
  DatabaseSession,
  DatabaseValue,
  QueryResult,
  Transaction,
} from "./contracts";

// A transaction and the service both stop admitting new work before release.
class Scope implements DatabaseSession {
  private active = true;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly executor: DatabaseExecutor) {}

  table<Row extends object = Record<string, unknown>>(name: string) {
    return QueryBuilder.from<Row>(this, name);
  }

  get dialect() {
    return this.executor.dialect;
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.active) throw new Error("Database scope is closed");
    const result = operation();
    this.pending.add(result);
    try {
      return await result;
    } finally {
      this.pending.delete(result);
    }
  }

  query<Row extends object = Record<string, unknown>>(
    sql: string,
    parameters?: readonly DatabaseValue[],
  ): Promise<QueryResult<Row>> {
    return this.run(() => this.executor.query<Row>(sql, parameters));
  }

  async drain(): Promise<void> {
    this.active = false;
    await Promise.allSettled(this.pending);
  }
}

export class DatabaseService extends Service implements DatabaseSession {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof DatabaseService
  >;
  static readonly adapter: DatabaseAdapter = BunSqlAdapter;

  private readonly adapter: DatabaseAdapter;
  private readonly context = new AsyncLocalStorage<Scope>();
  private current?: { connection: DatabaseConnection; scope: Scope };
  private opening: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly config: ConfigService) {
    super();
    this.adapter = new.target.adapter;
  }

  override async start(): Promise<void> {
    if (this.closing) await this.closing;
    if (this.current) return;
    await (this.opening ??= this.open().finally(() => {
      this.opening = undefined;
    }));
  }

  private async open() {
    const url = this.config.getOrThrow("DATABASE_URL");
    const connection = await this.adapter.connect(url);
    try {
      // Lazy pools must prove they can run a query before startup succeeds.
      await connection.query("SELECT 1");
    } catch (error) {
      try {
        await connection.close();
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          "Database startup and cleanup failed",
          { cause: cleanup },
        );
      }
      throw error;
    }
    this.current = { connection, scope: new Scope(connection) };
  }

  override stop(): Promise<void> {
    return (this.closing ??= this.close().finally(() => {
      this.closing = undefined;
    }));
  }

  private async close() {
    if (this.opening) await this.opening.catch(() => undefined);
    const current = this.current;
    if (!current) return;
    delete this.current;
    await current.scope.drain();
    await current.connection.close();
  }

  private get database() {
    if (!this.current) throw new Error("DatabaseService is not running");
    return this.current;
  }

  table<Row extends object = Record<string, unknown>>(name: string) {
    return QueryBuilder.from<Row>(this, name);
  }

  get dialect() {
    return (this.context.getStore() ?? this.database.scope).dialect;
  }

  async query<Row extends object = Record<string, unknown>>(
    sql: string,
    parameters?: readonly DatabaseValue[],
  ): Promise<QueryResult<Row>> {
    const scope = this.context.getStore() ?? this.database.scope;
    return scope.query<Row>(sql, parameters);
  }

  /** Join the caller's transaction, or own one if there is no caller. */
  async withTransaction<T>(work: Transaction<T, DatabaseSession>): Promise<T> {
    const tx = this.context.getStore();
    return tx ? tx.run(() => work(tx)) : this.transaction(work);
  }

  async transaction<T>(work: Transaction<T, DatabaseSession>): Promise<T> {
    if (this.context.getStore())
      throw new Error("Nested transactions are not supported");
    const { connection, scope } = this.database;
    return scope.run(() =>
      connection.transaction(async (executor) => {
        // Calls through injected services share this transaction, never another
        // request's. Retained handles cannot fall back to the pool after commit.
        const tx = new Scope(executor);
        try {
          return await this.context.run(tx, work, tx);
        } finally {
          await tx.drain();
        }
      }),
    );
  }
}

export class DatabaseProbe extends Probe {
  static readonly inject = [DatabaseService] as const satisfies Inject<
    typeof DatabaseProbe
  >;

  constructor(private readonly database: DatabaseService) {
    super();
  }

  async check(): Promise<boolean> {
    try {
      await this.database.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }
}
