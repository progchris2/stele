import type { DatabaseValue } from "./contracts";

const operators = [
  "=",
  "!=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "like",
  "not like",
] as const;
export type Comparison = (typeof operators)[number];
export type Aggregate = "COUNT" | "SUM" | "AVG" | "MIN" | "MAX";

export type Predicate = {
  connector: "AND" | "OR";
  column: string;
} & (
  | { operator: Comparison; value: DatabaseValue }
  | { operator: "in"; values: readonly DatabaseValue[] }
);

export interface Join {
  kind: "INNER" | "LEFT";
  table: string;
  left: string;
  right: string;
}

export interface QueryState {
  table: string;
  projection?: Readonly<Record<string, string>>;
  joins: readonly Join[];
  filters: readonly Predicate[];
  order: readonly { column: string; direction: "asc" | "desc" }[];
  limit?: number;
  offset?: number;
}

export interface CompiledQuery {
  readonly sql: string;
  readonly parameters: readonly DatabaseValue[];
}

export function integer(value: number, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new RangeError(`Expected an integer >= ${minimum}`);
  return value;
}

// One compiler per statement. Bind in SQL order, including SET before WHERE.
export class QueryCompiler {
  private readonly parameters: DatabaseValue[] = [];
  private readonly quote: string;
  private readonly table: string;

  constructor(
    private readonly dialect: string,
    private readonly state: QueryState,
  ) {
    if (!["postgres", "sqlite", "mysql"].includes(dialect))
      throw new Error("Unsupported query builder dialect");
    // SQLite can treat an unknown double-quoted column as a string literal.
    // Backticks make a misspelled filter fail instead of matching every row.
    this.quote = dialect === "postgres" ? '"' : "`";
    this.table = this.identifier(state.table);
  }

  private identifier(name: string) {
    if (typeof name !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
      throw new TypeError("Invalid SQL identifier");
    return this.quote + name + this.quote;
  }

  private column(name: string, table = this.state.table) {
    const parts = name.split(".");
    if (parts.length === 1) {
      return (
        (this.state.joins.length ? this.identifier(table) + "." : "") +
        this.identifier(name)
      );
    }
    if (parts.length !== 2) throw new TypeError("Invalid column reference");
    return parts.map((part) => this.identifier(part)).join(".");
  }

  private bind(value: DatabaseValue | undefined) {
    if (
      value === undefined ||
      (value !== null &&
        !(value instanceof Uint8Array) &&
        !["string", "boolean", "bigint", "number"].includes(typeof value))
    )
      throw new TypeError("Invalid query parameter");
    this.parameters.push(value);
    return this.dialect === "postgres" ? "$" + this.parameters.length : "?";
  }

  private predicate(filter: Predicate): string {
    const column = this.column(filter.column);
    if (filter.operator === "in") {
      if (!filter.values.length) return "1 = 0";
      return `${column} IN (${filter.values.map((value) => this.bind(value)).join(", ")})`;
    }
    if (!operators.includes(filter.operator))
      throw new TypeError("Invalid comparison operator");
    if (filter.value === null) {
      if (filter.operator === "=") return column + " IS NULL";
      if (filter.operator === "!=" || filter.operator === "<>")
        return column + " IS NOT NULL";
      throw new TypeError("Invalid comparison with null");
    }
    return `${column} ${filter.operator.toUpperCase()} ${this.bind(filter.value)}`;
  }

  private where() {
    // Preserve chaining order when mixing AND and OR.
    let expression = "";
    for (const filter of this.state.filters) {
      const term = this.predicate(filter);
      expression = expression
        ? `(${expression} ${filter.connector} ${term})`
        : term;
    }
    return expression ? " WHERE " + expression : "";
  }

  private projection() {
    if (!this.state.projection)
      return this.state.joins.length ? this.table + ".*" : "*";
    const columns = Object.entries(this.state.projection);
    if (!columns.length) throw new Error("Empty projection");
    return columns
      .map(
        ([alias, column]) =>
          this.column(column) +
          (alias === column && !alias.includes(".")
            ? ""
            : " AS " + this.identifier(alias)),
      )
      .join(", ");
  }

  select(aggregate?: Aggregate, column?: string): CompiledQuery {
    const { joins, order, limit, offset } = this.state;
    const projection = aggregate
      ? `${aggregate}(${column === undefined ? "*" : this.column(column)}) AS ${this.identifier("value")}`
      : this.projection();
    let sql = `SELECT ${projection} FROM ${this.table}`;
    for (const join of joins) {
      sql += ` ${join.kind} JOIN ${this.identifier(join.table)} ON ${this.column(join.left)} = ${this.column(join.right, join.table)}`;
    }
    sql += this.where();
    if (!aggregate) {
      if (order.length) {
        sql +=
          " ORDER BY " +
          order
            .map(({ column, direction }) => {
              if (direction !== "asc" && direction !== "desc")
                throw new TypeError("Invalid sort direction");
              return this.column(column) + " " + direction.toUpperCase();
            })
            .join(", ");
      }
      if (limit !== undefined) sql += " LIMIT " + this.bind(integer(limit));
      else if (offset !== undefined && this.dialect !== "postgres")
        sql +=
          this.dialect === "sqlite"
            ? " LIMIT -1"
            : " LIMIT 18446744073709551615";
      if (offset !== undefined) sql += " OFFSET " + this.bind(integer(offset));
    }
    return { sql, parameters: this.parameters };
  }

  private checkWrite(insert = false) {
    const { projection, joins, order, limit, offset, filters } = this.state;
    if (
      projection ||
      joins.length ||
      order.length ||
      limit !== undefined ||
      offset !== undefined
    )
      throw new Error("Read clauses cannot be used in a write");
    if (insert && filters.length) throw new Error("INSERT cannot have filters");
    if (!insert && !filters.length)
      throw new Error("UPDATE and DELETE require a filter");
  }

  insertReturning(
    values: Partial<Record<string, DatabaseValue>>,
    key: string,
  ): CompiledQuery {
    if (!values || typeof values !== "object" || Array.isArray(values))
      throw new TypeError("INSERT RETURNING requires a single row");
    this.identifier(key);
    this.checkWrite(true);
    const mysql = this.dialect === "mysql";
    const statement = Object.keys(values).length
      ? this.insert([values]).sql
      : `INSERT INTO ${this.table} ${mysql ? "() VALUES ()" : "DEFAULT VALUES"}`;
    return {
      sql: mysql ? statement : statement + " RETURNING *",
      parameters: this.parameters,
    };
  }

  insert(
    rows: readonly Partial<Record<string, DatabaseValue>>[],
  ): CompiledQuery {
    this.checkWrite(true);
    const keys = Object.keys(rows[0] ?? {});
    if (!keys.length) throw new Error("INSERT requires values");
    const columns = keys.map((key) => this.identifier(key)).join(", ");
    const values = rows.map((row) => {
      if (
        keys.length !== Object.keys(row).length ||
        keys.some((key) => !Object.hasOwn(row, key))
      )
        throw new Error("INSERT rows must have the same columns");
      return "(" + keys.map((key) => this.bind(row[key])).join(", ") + ")";
    });
    const sql = `INSERT INTO ${this.table} (${columns}) VALUES ${values.join(", ")}`;
    return { sql, parameters: this.parameters };
  }

  update(values: Partial<Record<string, DatabaseValue>>): CompiledQuery {
    this.checkWrite();
    const entries = Object.entries(values);
    if (!entries.length) throw new Error("UPDATE requires values");
    const assignments = entries.map(
      ([key, value]) => this.identifier(key) + " = " + this.bind(value),
    );
    const sql = `UPDATE ${this.table} SET ${assignments.join(", ")}${this.where()}`;
    return { sql, parameters: this.parameters };
  }

  delete(): CompiledQuery {
    this.checkWrite();
    return {
      sql: "DELETE FROM " + this.table + this.where(),
      parameters: this.parameters,
    };
  }
}
