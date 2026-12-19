import type { DatabaseValue } from "stele-database";
import type { Entity } from "./entity";

// Keep self-references independent of the target's static columns and relations.
export type ReferenceTarget = new (...args: never[]) => Entity;

interface Values {
  integer: number;
  float: number;
  string: string;
  text: string;
  boolean: boolean;
  datetime: Date;
}

export type ColumnType = keyof Values;
type Value<K extends ColumnType, N extends boolean> =
  Values[K] | (N extends true ? null : never);

export type ColumnDefault =
  | {
      readonly kind: "value";
      readonly value: Extract<DatabaseValue, string | number | boolean | null>;
    }
  | { readonly kind: "now" };

interface Options<
  K extends ColumnType,
  N extends boolean,
  P extends boolean = boolean,
> {
  readonly type: K;
  readonly name?: string;
  readonly length?: number;
  readonly nullable: N;
  readonly primary: P;
  readonly autoIncrement: boolean;
  readonly unique: boolean;
  readonly indexed?: true;
  readonly default?: ColumnDefault;
  readonly references?: () => ReferenceTarget;
}

export interface ColumnMetadata extends Options<ColumnType, boolean> {
  readonly property: string;
  readonly name: string;
}

/** Match the signed INTEGER emitted by server dialects. SQLite keeps safe JS integers. */
export function checkIntegerRange(
  dialect: string,
  type: ColumnType,
  value: unknown,
  path: string,
) {
  if (
    type === "integer" &&
    (dialect === "mysql" || dialect === "postgres") &&
    typeof value === "number" &&
    (value < -2147483648 || value > 2147483647)
  )
    throw new RangeError(
      `${path} exceeds the signed INTEGER range for ${dialect}`,
    );
}

/** Literal defaults and mapped entity fields obey the same value constraints. */
export function acceptsValue(
  {
    type,
    length,
    nullable,
  }: Pick<Options<ColumnType, boolean>, "type" | "length" | "nullable">,
  value: unknown,
): value is Values[ColumnType] | null {
  if (value === null) return nullable;
  switch (type) {
    case "integer":
      return Number.isSafeInteger(value);
    case "float":
      return Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "string":
    case "text":
      return (
        typeof value === "string" &&
        (length === undefined || [...value].length <= length)
      );
    case "datetime":
      return value instanceof Date && Number.isFinite(value.getTime());
  }
}

export type ColumnMap = Readonly<Record<string, Column>>;
export type InferColumns<C extends ColumnMap> = {
  -readonly [P in keyof C]: Value<
    C[P]["options"]["type"],
    C[P]["options"]["nullable"]
  >;
};

export type PrimaryKey<C extends ColumnMap> = {
  [K in keyof C]: true extends C[K]["options"]["primary"] ? K : never;
}[keyof C];
export type Identifier<C extends ColumnMap> = NonNullable<
  InferColumns<C>[PrimaryKey<C>]
>;

/** Fluent declarations are persistent. A common column can be reused across entities. */
export class Column<
  K extends ColumnType = ColumnType,
  N extends boolean = boolean,
  P extends boolean = boolean,
> {
  private constructor(readonly options: Options<K, N, P>) {
    Object.freeze(options);
    Object.freeze(this);
  }

  private static create<K extends ColumnType>(type: K) {
    return new Column({
      type,
      nullable: false,
      primary: false,
      autoIncrement: false,
      unique: false,
    });
  }

  static integer() {
    return Column.create("integer");
  }

  static float() {
    return Column.create("float");
  }

  static string(length = 255) {
    if (!Number.isSafeInteger(length) || length < 1)
      throw new RangeError("Column length must be a positive integer");
    return Column.create("string").with({ length });
  }

  static text() {
    return Column.create("text");
  }

  static boolean() {
    return Column.create("boolean");
  }

  static datetime() {
    return Column.create("datetime");
  }

  private with(patch: Partial<Options<K, N, P>>) {
    return new Column<K, N, P>({ ...this.options, ...patch });
  }

  name(name: string) {
    return this.with({ name });
  }

  primary() {
    if (this.options.nullable)
      throw new TypeError("Primary keys cannot be nullable");
    return new Column<K, N, true>({ ...this.options, primary: true });
  }

  unique() {
    return this.with({ unique: true });
  }

  /** Request a non-unique, single-column index in generated migrations. */
  index() {
    return this.with({ indexed: true });
  }

  /** Declare a SQL foreign key to the target's primary key for migrations. */
  references(target: () => ReferenceTarget) {
    if (typeof target !== "function" || this.options.references)
      throw new TypeError("Expected one foreign key target");
    return this.with({ references: target });
  }

  nullable() {
    if (this.options.primary || this.options.autoIncrement)
      throw new TypeError("Generated and primary keys cannot be nullable");
    return new Column<K, true, P>({ ...this.options, nullable: true });
  }

  autoIncrement(this: Column<"integer", false, P>) {
    if (
      this.options.type !== "integer" ||
      this.options.nullable ||
      this.options.default
    )
      throw new TypeError(
        "Auto-increment requires a non-null integer without a default",
      );
    return this.with({ autoIncrement: true });
  }

  private withDefault(value: ColumnDefault) {
    if (this.options.default || this.options.autoIncrement)
      throw new TypeError(
        "A column can only have one default or generation strategy",
      );
    return this.with({ default: Object.freeze(value) });
  }

  defaultNow(this: Column<"datetime", N, P>) {
    if (this.options.type !== "datetime")
      throw new TypeError("defaultNow requires datetime");
    return this.withDefault({ kind: "now" });
  }

  default(value: Value<K, N>) {
    if (!acceptsValue(this.options, value))
      throw new TypeError(`Invalid default for ${this.options.type} column`);
    return this.withDefault({
      kind: "value",
      value: value instanceof Date ? value.toISOString() : value,
    });
  }
}
