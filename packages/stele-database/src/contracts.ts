import type { QueryBuilder } from "./query-builder";

export type DatabaseValue =
  string | number | bigint | boolean | Uint8Array | null;

export interface QueryResult<Row extends object> {
  readonly rows: Row[];
  /** Rows returned, or rows changed for a write without a result set. */
  readonly count: number;
  /** MySQL's generated key from this statement, independent of pool reuse. */
  readonly insertId?: number | bigint | string;
}

/** Shared by the root service and a single transaction. */
export interface DatabaseExecutor {
  readonly dialect: string;
  query<Row extends object = Record<string, unknown>>(
    sql: string,
    parameters?: readonly DatabaseValue[],
  ): Promise<QueryResult<Row>>;
}

/** The public service and transaction share this API. Adapters only execute SQL. */
export interface DatabaseSession extends DatabaseExecutor {
  table<Row extends object = Record<string, unknown>>(
    name: string,
  ): QueryBuilder<Row>;
}

export type Transaction<
  T,
  Session extends DatabaseExecutor = DatabaseExecutor,
> = (tx: Session) => Promise<T>;

export interface DatabaseConnection extends DatabaseExecutor {
  /** Pin a connection, commit on success and roll back on rejection. */
  transaction<T>(work: Transaction<T>): Promise<T>;
  close(): Promise<void>;
}

/** Each call creates an independently owned connection or pool. */
export interface DatabaseAdapter {
  connect(url: string): DatabaseConnection | Promise<DatabaseConnection>;
}
