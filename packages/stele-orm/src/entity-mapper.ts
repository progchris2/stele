import type { DatabaseValue } from "stele-database";
import type { ColumnMetadata, InferColumns } from "./column";
import { readValue, writeValue } from "./conversion";
import {
  Entity,
  type DeclaredColumns,
  type EntityClass,
  type EntityMetadata,
} from "./entity";

/** Converts data only. The caller owns queries, defaults and transaction scope. */
export class EntityMapper<T extends EntityClass> {
  readonly metadata: EntityMetadata<T>;
  private readonly columns: readonly ColumnMetadata[];

  constructor(
    private readonly model: {
      new (): InstanceType<T>;
      readonly prototype: string extends keyof T["columns"]
        ? Entity
        : DeclaredColumns<T>;
    } & T,
    private readonly dialect = "sqlite",
  ) {
    if (!(model.prototype instanceof Entity))
      throw new TypeError("Expected a class extending Entity");
    if (!["sqlite", "mysql", "postgres"].includes(dialect))
      throw new TypeError("Unsupported mapping dialect");
    this.metadata = model.metadata() as EntityMetadata<T>;
    this.columns = Object.values(this.metadata.columns);
  }

  columnName(property: keyof T["columns"] & string): string {
    if (!Object.hasOwn(this.metadata.columns, property))
      throw new TypeError(`Unknown property on ${this.metadata.table}`);
    return this.metadata.columns[property].name;
  }

  hydrate(row: object): InstanceType<T> {
    const { table } = this.metadata;
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new TypeError(`Expected a SQL row for ${table}`);
    const fields: Record<string, unknown> = Object.create(null);
    for (const column of this.columns) {
      const field = Object.getOwnPropertyDescriptor(row, column.name);
      if (!field) throw new TypeError(`Missing column ${table}.${column.name}`);
      fields[column.property] = readValue(table, column, field.value);
    }
    // Validate before constructing, then initialize real instance/private fields.
    return Object.assign(new this.model(), fields);
  }

  hydrateMany(rows: readonly object[]): InstanceType<T>[] {
    return rows.map((row) => this.hydrate(row));
  }

  toRow(
    values: string extends keyof T["columns"]
      ? object
      : Partial<InferColumns<T["columns"]>>,
  ): Record<string, DatabaseValue> {
    const { table, columns } = this.metadata;
    if (!(values instanceof this.model)) {
      if (
        values instanceof Entity ||
        !values ||
        typeof values !== "object" ||
        Array.isArray(values)
      )
        throw new TypeError(`Expected an entity or field values for ${table}`);
      for (const property of Object.keys(values)) {
        if (!Object.hasOwn(columns, property))
          throw new TypeError(`Unknown property writing ${table}`);
      }
    }
    const row: Record<string, DatabaseValue> = Object.create(null);
    for (const column of this.columns) {
      const field = Object.getOwnPropertyDescriptor(values, column.property);
      if (!field) continue;
      row[column.name] = writeValue(table, column, field.value, this.dialect);
    }
    return row;
  }
}
