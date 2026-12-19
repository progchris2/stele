import type { DatabaseExecutor, DatabaseValue } from "./contracts";
import {
  type Aggregate,
  type Comparison,
  type CompiledQuery,
  type Join,
  type Predicate,
  type QueryState,
  integer,
  QueryCompiler,
} from "./query-compiler";

type Key<Row> = keyof Row & string;
type Column<Row> = Key<Row> | `${string}.${string}`;
type NumericColumn<Row> =
  | `${string}.${string}`
  | {
      [K in Key<Row>]: unknown extends Row[K]
        ? K
        : NonNullable<Row[K]> extends number | bigint
          ? K
          : never;
    }[Key<Row>];
type Field<Row, K> = K extends keyof Row ? Row[K] : unknown;
export type QueryValue<Row, K> = Field<Row, K> & DatabaseValue;
export type QueryValues<Row> = { [K in Key<Row>]?: QueryValue<Row, K> };
type Condition<Row, K> =
  | [value: QueryValue<Row, K>]
  | [operator: Comparison, value: QueryValue<Row, K>];
type Selection<Row, K extends string> = {
  [P in K as P extends `${string}.${infer Name}` ? Name : P]: Field<Row, P>;
};

export interface Page<Row> {
  readonly data: Row[];
  readonly total: number;
  readonly page: number;
  readonly perPage: number;
  readonly lastPage: number;
}

/** Immutable: a shared base query can serve independent requests. */
export class QueryBuilder<Row extends object, Result extends object = Row> {
  private constructor(
    private readonly executor: DatabaseExecutor,
    private readonly state: QueryState,
  ) {}

  static from<Row extends object = Record<string, unknown>>(
    executor: DatabaseExecutor,
    table: string,
  ) {
    return new QueryBuilder<Row>(executor, {
      table,
      joins: [],
      filters: [],
      order: [],
    });
  }

  private with<Next extends object = Result>(patch: Partial<QueryState>) {
    return new QueryBuilder<Row, Next>(this.executor, {
      ...this.state,
      ...patch,
    });
  }

  select<K extends Column<Row>>(
    first: K,
    ...rest: K[]
  ): QueryBuilder<Row, Selection<Row, K>>;
  select<const Map extends Record<string, Column<Row>>>(
    aliases: Map,
  ): QueryBuilder<Row, { -readonly [K in keyof Map]: Field<Row, Map[K]> }>;
  select(
    first: string | Record<string, string>,
    ...rest: string[]
  ): QueryBuilder<Row, object> {
    if (typeof first === "object")
      return this.with({ projection: { ...first } });
    const columns = [first, ...rest];
    const projection = Object.fromEntries(
      columns.map((name) => [name.split(".").at(-1), name]),
    );
    if (Object.keys(projection).length !== columns.length)
      throw new Error("Duplicate result column, specify aliases");
    return this.with({ projection });
  }

  private filter(...predicates: Predicate[]) {
    return this.with({ filters: [...this.state.filters, ...predicates] });
  }

  private compare<K extends Column<Row>>(
    connector: Predicate["connector"],
    column: K,
    condition: Condition<Row, K>,
  ) {
    const [operator, value] =
      condition.length === 1 ? ["=" as const, condition[0]] : condition;
    return this.filter({ connector, column, operator, value });
  }

  where<K extends Column<Row>>(
    ...args:
      [values: QueryValues<Row>] | [column: K, ...condition: Condition<Row, K>]
  ) {
    const [column, ...condition] = args;
    if (typeof column === "string")
      return this.compare("AND", column, condition as Condition<Row, K>);
    const entries = Object.entries<DatabaseValue | undefined>(column);
    if (!entries.length) throw new Error("Empty filter");
    return this.filter(
      ...entries.map(([key, value]): Predicate => {
        if (value === undefined) throw new TypeError("Invalid query parameter");
        return { connector: "AND", column: key, operator: "=", value };
      }),
    );
  }

  orWhere<K extends Column<Row>>(column: K, ...condition: Condition<Row, K>) {
    return this.compare("OR", column, condition);
  }

  whereIn<K extends Column<Row>>(
    column: K,
    values: readonly QueryValue<Row, K>[],
  ) {
    return this.filter({
      connector: "AND",
      column,
      operator: "in",
      values: [...values],
    });
  }

  whereNull(column: Column<Row>) {
    return this.filter({
      connector: "AND",
      column,
      operator: "=",
      value: null,
    });
  }

  whereNotNull(column: Column<Row>) {
    return this.filter({
      connector: "AND",
      column,
      operator: "!=",
      value: null,
    });
  }

  private addJoin(
    kind: Join["kind"],
    table: string,
    left: Column<Row>,
    right: string,
  ) {
    return this.with({
      joins: [...this.state.joins, { kind, table, left, right }],
    });
  }

  join(table: string, left: Column<Row>, right: string) {
    return this.addJoin("INNER", table, left, right);
  }

  leftJoin(table: string, left: Column<Row>, right: string) {
    return this.addJoin("LEFT", table, left, right);
  }

  orderBy(column: Column<Row>, direction: "asc" | "desc" = "asc") {
    return this.with({ order: [...this.state.order, { column, direction }] });
  }

  limit(limit: number) {
    return this.with({ limit: integer(limit) });
  }

  offset(offset: number) {
    return this.with({ offset: integer(offset) });
  }

  private compiler() {
    return new QueryCompiler(this.executor.dialect, this.state);
  }

  toSQL(): CompiledQuery {
    return this.compiler().select();
  }

  async get(): Promise<Result[]> {
    const { sql, parameters } = this.toSQL();
    return (await this.executor.query<Result>(sql, parameters)).rows;
  }

  async first(): Promise<Result | undefined> {
    return (await this.limit(this.state.limit === 0 ? 0 : 1).get())[0];
  }

  async paginate(page: number, perPage = 20): Promise<Page<Result>> {
    integer(page, 1);
    integer(perPage, 1);
    const window = this.limit(perPage).offset((page - 1) * perPage);
    const total = await this.count();
    return {
      data: await window.get(),
      total,
      page,
      perPage,
      lastPage: Math.ceil(total / perPage),
    };
  }

  private async aggregate<T>(name: Aggregate, column?: Column<Row>) {
    const { sql, parameters } = this.compiler().select(name, column);
    const { rows } = await this.executor.query<{ value: T }>(sql, parameters);
    return rows[0]!.value;
  }

  async count(column?: Column<Row>): Promise<number> {
    return integer(Number(await this.aggregate("COUNT", column)));
  }

  private async numeric(name: "AVG" | "SUM", column: Column<Row>) {
    const value = await this.aggregate(name, column);
    if (value === null) return null;
    const result = Number(value);
    if (!Number.isFinite(result) || Math.abs(result) > Number.MAX_SAFE_INTEGER)
      throw new RangeError("Aggregate outside the supported numeric range");
    return result;
  }

  sum(column: NumericColumn<Row>) {
    return this.numeric("SUM", column);
  }

  avg(column: NumericColumn<Row>) {
    return this.numeric("AVG", column);
  }

  min<K extends Column<Row>>(column: K) {
    return this.aggregate<Field<Row, K> | null>("MIN", column);
  }

  max<K extends Column<Row>>(column: K) {
    return this.aggregate<Field<Row, K> | null>("MAX", column);
  }

  private async write({ sql, parameters }: CompiledQuery) {
    return (await this.executor.query(sql, parameters)).count;
  }

  async insert(
    values: QueryValues<Row> | readonly QueryValues<Row>[],
  ): Promise<number> {
    const rows = Array.isArray(values) ? values : [values];
    return this.write(this.compiler().insert(rows));
  }

  /** Use a transaction for the MySQL insert and subsequent key lookup. */
  async insertReturning(values: QueryValues<Row>, key: Key<Row>): Promise<Row> {
    const { sql, parameters } = this.compiler().insertReturning(values, key);
    const suppliedId = Object.hasOwn(values, key) ? values[key] : undefined;
    const result = await this.executor.query<Row>(sql, parameters);
    if (result.rows[0]) return result.rows[0];
    if (this.executor.dialect === "mysql") {
      const id = suppliedId ?? result.insertId;
      if (id != null) {
        const row = await QueryBuilder.from<Row>(
          this.executor,
          this.state.table,
        )
          .where(key, id as QueryValue<Row, typeof key>)
          .first();
        if (row) return row;
      }
    }
    throw new Error("Could not retrieve the inserted row");
  }

  async update(values: QueryValues<Row>): Promise<number> {
    return this.write(this.compiler().update(values));
  }

  async delete(): Promise<number> {
    return this.write(this.compiler().delete());
  }
}
