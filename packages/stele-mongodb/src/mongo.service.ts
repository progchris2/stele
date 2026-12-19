import { AsyncLocalStorage } from "node:async_hooks";
import type { ClientSession, Db, Document, MongoClient } from "mongodb";
import { ConfigService, type Inject, Probe, Service } from "stele-core";
import {
  MongoCollection,
  type MongoOperation,
  type MongoSession,
} from "./collection";
import { MongoAdapter, type MongoConnector } from "./mongo.adapter";

class Scope implements MongoSession {
  private active = true;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    readonly db: Db,
    private readonly session?: ClientSession,
  ) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.active) throw new Error("MongoDB scope is closed");
    if (this.session && this.pending.size)
      throw new Error("MongoDB transaction operations must run sequentially");
    const result = operation();
    this.pending.add(result);
    try {
      return await result;
    } finally {
      this.pending.delete(result);
    }
  }

  async drain() {
    this.active = false;
    const pending = this.pending.size;
    await Promise.allSettled(this.pending);
    if (this.session && pending)
      throw new Error(
        "Await all operations before leaving a MongoDB transaction",
      );
  }

  collection<Row extends Document = Document>(
    name: string,
  ): MongoCollection<Row> {
    return new MongoCollection<Row>((work) => this.execute(name, work));
  }

  execute<Row extends Document, T>(name: string, work: MongoOperation<Row, T>) {
    return this.run(() =>
      work(
        this.db.collection<Row>(name),
        this.session ? { session: this.session } : {},
      ),
    );
  }
}

export class MongoService extends Service implements MongoSession {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof MongoService
  >;
  static readonly adapter: MongoConnector = MongoAdapter;

  private readonly adapter: MongoConnector;
  private readonly context = new AsyncLocalStorage<Scope>();
  private current?: { client: MongoClient; scope: Scope };
  private opening: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly config: ConfigService) {
    super();
    this.adapter = new.target.adapter;
  }

  override async start() {
    if (this.closing) await this.closing;
    if (this.current) return;
    await (this.opening ??= this.open().finally(() => {
      this.opening = undefined;
    }));
  }

  private async open() {
    const client = await this.adapter.connect(
      this.config.getOrThrow("MONGODB_URL"),
    );
    try {
      const db = client.db();
      await db.command({ ping: 1 });
      this.current = { client, scope: new Scope(db) };
    } catch (error) {
      try {
        await client.close();
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          "MongoDB startup and cleanup failed",
          { cause: cleanup },
        );
      }
      throw error;
    }
  }

  override stop() {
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
    await current.client.close();
  }

  private get database() {
    if (!this.current) throw new Error("MongoService is not running");
    return this.current;
  }

  async ping(): Promise<void> {
    const { scope } = this.database;
    await scope.run(() => scope.db.command({ ping: 1 }));
  }

  collection<Row extends Document = Document>(
    name: string,
  ): MongoCollection<Row> {
    // A cached collection created outside a transaction joins it at call time.
    // A handle acquired inside a transaction expires with that attempt.
    const tx = this.context.getStore();
    if (tx) return tx.collection<Row>(name);
    return new MongoCollection<Row>(async (work) => {
      const scope = this.context.getStore() ?? this.database.scope;
      return scope.execute(name, work);
    });
  }

  async transaction<T>(work: (tx: MongoSession) => Promise<T>): Promise<T> {
    if (this.context.getStore())
      throw new Error("Nested transactions are not supported");
    const { client, scope } = this.database;
    return scope.run(() =>
      client.withSession((session) =>
        session.withTransaction(async () => {
          const tx = new Scope(scope.db, session);
          try {
            return await this.context.run(tx, work, tx);
          } finally {
            await tx.drain();
          }
        }),
      ),
    );
  }
}

export class MongoProbe extends Probe {
  static readonly inject = [MongoService] as const satisfies Inject<
    typeof MongoProbe
  >;

  constructor(private readonly mongo: MongoService) {
    super();
  }

  async check(): Promise<boolean> {
    try {
      await this.mongo.ping();
      return true;
    } catch {
      return false;
    }
  }
}
