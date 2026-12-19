import { SQL } from "bun";
import type {
  DatabaseConnection,
  DatabaseExecutor,
  DatabaseValue,
  QueryResult,
  Transaction,
} from "./contracts";

class BunExecutor implements DatabaseExecutor {
  constructor(
    protected readonly client: SQL,
    readonly dialect: string,
  ) {}

  async query<Row extends object = Record<string, unknown>>(
    sql: string,
    parameters: readonly DatabaseValue[] = [],
  ): Promise<QueryResult<Row>> {
    // The SQL is application code. Only values go through driver bindings.
    const rows = await this.client.unsafe<Row[]>(sql, [...parameters]);
    // MySQL reports writes via affectedRows, SQLite and PostgreSQL via count.
    return {
      rows: [...rows],
      count: rows.length || rows.affectedRows || rows.count,
      ...(this.dialect === "mysql" && rows.lastInsertRowid
        ? { insertId: rows.lastInsertRowid }
        : {}),
    };
  }
}

class BunConnection extends BunExecutor implements DatabaseConnection {
  private tail = Promise.resolve();
  private initialized = false;

  // Bun uses one SQLite handle. Keep unrelated work out of a transaction
  // even when its callback yields. Server databases use the driver's pool.
  private run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.dialect !== "sqlite") return operation();
    const result = this.tail.then(async () => {
      // Bun opens SQLite lazily. Configure the single handle inside its queue,
      // before even a first begin() (SQLite ignores this pragma inside BEGIN).
      if (!this.initialized) {
        await super.query("PRAGMA foreign_keys = ON");
        const { rows } = await super.query("PRAGMA foreign_keys");
        if (rows[0]?.foreign_keys !== 1)
          throw new Error("Could not enable SQLite foreign keys");
        this.initialized = true;
      }
      return operation();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  override query<Row extends object = Record<string, unknown>>(
    sql: string,
    parameters?: readonly DatabaseValue[],
  ): Promise<QueryResult<Row>> {
    return this.run(() => super.query<Row>(sql, parameters));
  }

  transaction<T>(work: Transaction<T>): Promise<T> {
    return this.run(async () => {
      // Preserve the callback value, including arrays, across Bun's begin().
      const result = await this.client.begin(async (client) => ({
        value: await work(new BunExecutor(client, this.dialect)),
      }));
      return result.value;
    });
  }

  async close(): Promise<void> {
    await this.tail;
    await this.client.close();
  }
}

export class BunSqlAdapter {
  static connect(url: string): DatabaseConnection {
    if (
      url !== ":memory:" &&
      !/^(?:sqlite|postgres(?:ql)?|mysql):\/\/\S+/.test(url)
    ) {
      throw new Error("Expected a SQLite, PostgreSQL or MySQL DATABASE_URL");
    }
    const client = new SQL(url);
    return new BunConnection(client, client.options.adapter!);
  }
}
