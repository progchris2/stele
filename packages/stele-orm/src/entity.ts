import {
  Column,
  type ColumnMap,
  type ColumnMetadata,
  type InferColumns,
} from "./column";
import { inspectHooks, type EntityHooks } from "./hooks";

interface EntityTarget {
  new (...args: never[]): Entity;
  readonly prototype: Entity;
  readonly table: string;
  readonly columns: ColumnMap;
  metadata(): EntityMetadata;
}

// Foreign-key inference must not depend on the target's own relations.
export interface EntityClass extends EntityTarget {
  readonly relations?: Readonly<Record<string, Relation>>;
  readonly hooks?: EntityHooks<EntityTarget>;
}

export interface EntityMetadata<T extends EntityClass = EntityClass> {
  readonly table: string;
  readonly primaryKey: ColumnMetadata;
  readonly columns: { readonly [P in keyof T["columns"]]: ColumnMetadata };
  readonly relations: Readonly<NonNullable<T["relations"]>>;
  readonly hooks: Readonly<EntityHooks<T>>;
}

function identifier(name: string, context: string) {
  if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new TypeError(`Invalid ${context} identifier`);
}

function property(name: string, entity: EntityClass) {
  identifier(name, "property");
  if (name in entity.prototype || name === "prototype")
    throw new TypeError(
      `${entity.table}.${name} conflicts with an entity member`,
    );
}

type RelatedClass = EntityTarget & (new () => Entity);
export type RelationKind = "hasMany" | "hasOne" | "belongsTo";

/** A target is resolved only on request, after all class declarations have run. */
export class Relation<
  T extends RelatedClass = RelatedClass,
  K extends RelationKind = RelationKind,
> {
  #target?: T;

  private constructor(
    readonly kind: K,
    private readonly resolve: () => T,
    readonly foreignKey: string,
  ) {
    if (typeof resolve !== "function")
      throw new TypeError("Expected an entity resolver");
    identifier(foreignKey, "foreign key");
    Object.freeze(this);
  }

  static hasMany<T extends RelatedClass>(
    target: () => T,
    foreignKey: keyof T["columns"] & string,
  ) {
    return new Relation("hasMany", target, foreignKey);
  }

  static hasOne<T extends RelatedClass>(
    target: () => T,
    foreignKey: keyof T["columns"] & string,
  ) {
    return new Relation("hasOne", target, foreignKey);
  }

  static belongsTo<T extends RelatedClass>(
    target: () => T,
    foreignKey: string,
  ) {
    return new Relation("belongsTo", target, foreignKey);
  }

  target(): T {
    if (this.#target) return this.#target;
    const entity = this.resolve();
    if (!(entity?.prototype instanceof Entity))
      throw new TypeError("Expected a relation target extending Entity");
    if (
      this.kind !== "belongsTo" &&
      !Object.hasOwn(metadataFor(entity).columns, this.foreignKey)
    )
      throw new TypeError(
        `Unknown foreign key ${entity.table}.${this.foreignKey}`,
      );
    return (this.#target = entity);
  }
}

function inspect(entity: EntityClass): EntityMetadata {
  identifier(entity.table, "table");
  if (
    !entity.columns ||
    typeof entity.columns !== "object" ||
    Array.isArray(entity.columns)
  )
    throw new TypeError(`Expected static columns on ${entity.table}`);
  if (
    entity.relations !== undefined &&
    (!entity.relations ||
      typeof entity.relations !== "object" ||
      Array.isArray(entity.relations))
  )
    throw new TypeError(`Expected static relations on ${entity.table}`);
  const columns: Record<string, ColumnMetadata> = Object.create(null);
  const names = new Set<string>();
  let primaryKey: ColumnMetadata | undefined;
  for (const [key, column] of Object.entries(entity.columns)) {
    property(key, entity);
    if (!(column instanceof Column))
      throw new TypeError(`Expected Column at ${entity.table}.${key}`);
    const options = column.options;
    const { name = key, ...definition } = options;
    identifier(name, "column");
    if (names.has(name.toLowerCase()))
      throw new TypeError(`Duplicate column ${entity.table}.${name}`);
    names.add(name.toLowerCase());
    if (options.autoIncrement && !options.primary)
      throw new TypeError(
        `Auto-increment requires a primary key at ${entity.table}.${key}`,
      );
    const metadata = Object.freeze({ property: key, name, ...definition });
    columns[key] = metadata;
    if (options.primary) {
      if (primaryKey)
        throw new TypeError(`Multiple primary keys on ${entity.table}`);
      primaryKey = metadata;
    }
  }
  if (!primaryKey)
    throw new TypeError(`Missing primary key on ${entity.table}`);

  const relations: Record<string, Relation> = Object.create(null);
  for (const [key, relation] of Object.entries(entity.relations ?? {})) {
    property(key, entity);
    if (Object.hasOwn(columns, key))
      throw new TypeError(
        `Relation conflicts with column ${entity.table}.${key}`,
      );
    if (!(relation instanceof Relation))
      throw new TypeError(`Expected Relation at ${entity.table}.${key}`);
    if (
      relation.kind === "belongsTo" &&
      !Object.hasOwn(columns, relation.foreignKey)
    )
      throw new TypeError(
        `Unknown foreign key ${entity.table}.${relation.foreignKey}`,
      );
    relations[key] = relation;
  }
  return Object.freeze({
    table: entity.table,
    primaryKey,
    columns: Object.freeze(columns),
    relations: Object.freeze(relations),
    hooks: inspectHooks(entity.table, entity.hooks),
  });
}

const cache = new WeakMap<EntityClass, EntityMetadata>();

function metadataFor(entity: EntityClass) {
  let result = cache.get(entity);
  if (!result) {
    result = inspect(entity);
    cache.set(entity, result);
  }
  return result;
}

// Both directions matter: a nullable column must not become a required value.
export type DeclaredColumns<
  T extends EntityClass,
  Fields = InferColumns<T["columns"]>,
> = {
  [P in keyof Fields]: P extends keyof T["prototype"]
    ? Fields[P] extends T["prototype"][P]
      ? Fields[P]
      : never
    : Fields[P];
};

export abstract class Entity {
  declare private readonly entityBrand: void;

  static metadata<T extends EntityClass>(
    this: T & { readonly prototype: DeclaredColumns<T> },
  ): EntityMetadata<T> {
    return metadataFor(this) as EntityMetadata<T>;
  }
}
