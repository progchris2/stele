import { type Inject, Service } from "stele-core";
import type { DatabaseSession, DatabaseValue } from "./contracts";
import { DatabaseService } from "./database.service";
import type {
  Page,
  QueryBuilder,
  QueryValues,
  QueryValue,
} from "./query-builder";

type Table<Key extends string> =
  | ("id" extends Key ? string : never)
  | { readonly name: string; readonly primaryKey: Key };

/** A single-table service. The session owns connections and transactions. */
export abstract class Repository<
  Row extends Record<
    Key,
    string extends Key ? DatabaseValue : NonNullable<DatabaseValue>
  >,
  Key extends string = "id",
> extends Service {
  static readonly inject = [DatabaseService] as const satisfies Inject<
    typeof Repository
  >;

  abstract readonly table: Table<Key>;

  constructor(protected readonly db: DatabaseSession) {
    super();
  }

  private get primaryKey(): Key {
    // The string shorthand is available only for tables keyed by id.
    return typeof this.table === "string"
      ? ("id" as Key)
      : this.table.primaryKey;
  }

  protected query(): QueryBuilder<Row> {
    return this.db.table<Row>(
      typeof this.table === "string" ? this.table : this.table.name,
    );
  }

  private byId(id: QueryValue<Row, Key>) {
    if (id == null) throw new TypeError("Expected a primary key value");
    return this.query().where(this.primaryKey, id);
  }

  async findById(id: QueryValue<Row, Key>): Promise<Row | undefined> {
    return this.byId(id).first();
  }

  async findAll(): Promise<Row[]> {
    return this.query().get();
  }

  async findBy(criteria: QueryValues<Row>): Promise<Row[]> {
    return this.query().where(criteria).get();
  }

  async findOneBy(criteria: QueryValues<Row>): Promise<Row | undefined> {
    return this.query().where(criteria).first();
  }

  async count(criteria?: QueryValues<Row>): Promise<number> {
    const query = this.query();
    return (criteria === undefined ? query : query.where(criteria)).count();
  }

  async paginate(page: number, perPage = 20): Promise<Page<Row>> {
    return this.query().orderBy(this.primaryKey).paginate(page, perPage);
  }

  async create(values: QueryValues<Row>): Promise<number> {
    return this.query().insert(values);
  }

  async createReturning(values: QueryValues<Row>): Promise<Row> {
    return this.query().insertReturning(values, this.primaryKey);
  }

  async update(
    id: QueryValue<Row, Key>,
    changes: QueryValues<Row> &
      (string extends Key ? unknown : { [K in Key]?: never }),
  ): Promise<number> {
    const key = this.primaryKey.toLowerCase();
    if (Object.keys(changes).some((column) => column.toLowerCase() === key))
      throw new TypeError("Cannot update the primary key");
    return this.byId(id).update(changes);
  }

  async delete(id: QueryValue<Row, Key>): Promise<number> {
    return this.byId(id).delete();
  }
}
