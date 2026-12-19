import type { DatabaseSession, DatabaseValue } from "stele-database";
import type { ColumnMetadata } from "./column";
import { writeValue } from "./conversion";
import type { Entity, EntityClass, EntityMetadata, Relation } from "./entity";
import { EntityMapper } from "./entity-mapper";
import { afterLoad } from "./hooks";

// Follow only the requested segments. Bidirectional schemas need no depth limit.
type Target<R> = R extends Relation<infer M> ? M : never;
export type RelationPath<M, P extends string> = M extends {
  readonly relations: infer R;
}
  ? P extends `${infer Name}.${infer Rest}`
    ? Name extends keyof R
      ? `${Name}.${RelationPath<Target<R[Name]>, Rest>}`
      : never
    : P extends keyof R
      ? P
      : never
  : never;

export type ReadOptions<M, P extends string> = {
  readonly with: readonly (P & RelationPath<M, P>)[];
};

type Plan = Map<string, Branch>;
type Related = ReturnType<Relation["target"]>;
interface Branch {
  readonly mapper: EntityMapper<Related>;
  readonly sourceTable: string;
  readonly source: ColumnMetadata;
  readonly target: ColumnMetadata;
  readonly matchTextInMySQL: boolean;
  readonly many: boolean;
  readonly children: Plan;
}

// Leave room for other predicates under SQLite's parameter limit.
const batchSize = 500;

// ELT selects a bound string by position. The target column determines equality
// and remains indexable, even when its collation differs from the connection's.
// Only validated metadata and positions enter the SQL. "$" is not a mapped name.
async function mysqlTextRows(
  db: DatabaseSession,
  { table, columns, primaryKey }: EntityMetadata,
  target: ColumnMetadata,
  keys: readonly DatabaseValue[],
) {
  const projection = Object.values(columns)
    .map((c) => `t.\`${c.name}\``)
    .join(", ");
  const from = `FROM \`${table}\` AS t`;
  const column = `t.\`${target.name}\``;
  const order = `ORDER BY t.\`${primaryKey.name}\``;
  const sql =
    keys.length === 1
      ? `SELECT ${projection}, 1 AS \`$slot\` ${from} WHERE ${column} = ? ${order}`
      : `SELECT ${projection}, k.pos AS \`$slot\` ${from} ` +
        `JOIN (VALUES ${keys.map((_, i) => `ROW(${i + 1})`).join(", ")}) AS k(pos) ` +
        `ON ${column} = ELT(k.pos, ${keys.map(() => "?").join(", ")}) ${order}`;
  return (await db.query(sql, keys)).rows;
}

function branch(
  metadata: EntityMetadata,
  name: string,
  dialect: string,
): Branch {
  const relation = metadata.relations[name];
  if (!relation)
    throw new TypeError(`Unknown relation ${metadata.table}.${name}`);
  const mapper = new EntityMapper<Related>(relation.target(), dialect);
  const inverse = relation.kind === "belongsTo";
  const source = inverse
    ? metadata.columns[relation.foreignKey]!
    : metadata.primaryKey;
  const target = inverse
    ? mapper.metadata.primaryKey
    : mapper.metadata.columns[relation.foreignKey]!;
  const strings = [source.type, target.type].every(
    (type) => type === "string" || type === "text",
  );
  if (source.type !== target.type && !strings)
    throw new TypeError(
      `Incompatible keys for relation ${metadata.table}.${name}`,
    );
  return {
    mapper,
    sourceTable: metadata.table,
    source,
    target,
    matchTextInMySQL: strings && dialect === "mysql",
    many: relation.kind === "hasMany",
    children: new Map(),
  };
}

/** One plan per read. Shared prefixes, including duplicate paths, use one branch. */
export class RelationLoader {
  private readonly plan: Plan = new Map();

  constructor(
    private readonly db: DatabaseSession,
    private readonly model: EntityClass,
    paths: readonly string[],
  ) {
    if (!Array.isArray(paths))
      throw new TypeError("Expected an array of relation paths");
    for (const path of paths) {
      if (typeof path !== "string")
        throw new TypeError("Expected a relation path");
      let metadata = model.metadata();
      let plan = this.plan;
      for (const name of path.split(".")) {
        let next = plan.get(name);
        if (!next) {
          next = branch(metadata, name, db.dialect);
          plan.set(name, next);
        }
        metadata = next.mapper.metadata;
        plan = next.children;
      }
    }
  }

  /** Existing parents passed to load() have already had their read hooks. */
  async read<T extends Entity | readonly Entity[]>(input: T): Promise<T> {
    if (this.plan.size) await this.load(input);
    const metadata = this.model.metadata();
    if (metadata.hooks.afterLoad)
      await afterLoad(
        metadata,
        this.db,
        Array.isArray(input) ? input : [input as Entity],
      );
    return input;
  }

  async load<T extends Entity | readonly Entity[]>(input: T): Promise<T> {
    const parents: readonly Entity[] = Array.isArray(input)
      ? input
      : [input as Entity];
    if (parents.some((parent) => !(parent instanceof this.model)))
      throw new TypeError("Expected matching entity instances");
    await this.collect(this.plan, parents);
    return input;
  }

  private key(entity: Entity, table: string, column: ColumnMetadata) {
    return writeValue(
      table,
      column,
      Reflect.get(entity, column.property),
      this.db.dialect,
    );
  }

  private async fetchGroups(
    name: string,
    { mapper, target, many, matchTextInMySQL }: Branch,
    keys: readonly DatabaseValue[],
  ) {
    const unique = [...new Set(keys.filter((key) => key !== null))];
    const groups = new Map<DatabaseValue, Entity[]>();
    const related: Entity[] = [];
    const { table, primaryKey } = mapper.metadata;
    // Different spellings, even in separate batches, may match the same row.
    const byId = matchTextInMySQL ? new Map<unknown, Entity>() : undefined;
    for (let i = 0; i < unique.length; i += batchSize) {
      const batch = unique.slice(i, i + batchSize);
      const rows = matchTextInMySQL
        ? await mysqlTextRows(this.db, mapper.metadata, target, batch)
        : await this.db
            .table(table)
            .whereIn(target.name, batch)
            .orderBy(primaryKey.name)
            .get();
      for (const row of rows) {
        let entity: Entity;
        let key: DatabaseValue;
        if (byId) {
          const matched = batch[Number(row.$slot) - 1];
          if (matched === undefined)
            throw new Error(`Invalid MySQL match for relation ${name}`);
          key = matched;
          const rawId = row[primaryKey.name];
          const id = rawId instanceof Date ? rawId.getTime() : rawId;
          const known = byId.get(id);
          entity = known ?? mapper.hydrate(row);
          if (!known) {
            byId.set(id, entity);
            related.push(entity);
          }
        } else {
          entity = mapper.hydrate(row);
          key = this.key(entity, table, target);
          related.push(entity);
        }
        const group = groups.get(key);
        if (!group) groups.set(key, [entity]);
        else if (many) group.push(entity);
        else throw new Error(`Multiple matches for hasOne relation ${name}`);
      }
    }
    return { groups, related };
  }

  private async collect(plan: Plan, parents: readonly Entity[]): Promise<void> {
    if (!parents.length) return;
    // Keep existing parents untouched if a sibling's query or hook fails.
    const attach: (() => void)[] = [];
    for (const [name, branch] of plan) {
      const { mapper, sourceTable, source, many, children } = branch;
      const keys = parents.map((parent) =>
        this.key(parent, sourceTable, source),
      );
      const { groups, related } = await this.fetchGroups(name, branch, keys);
      if (children.size) await this.collect(children, related);
      if (mapper.metadata.hooks.afterLoad)
        await afterLoad(mapper.metadata, this.db, related);
      attach.push(() => {
        parents.forEach((parent, index) => {
          const group = groups.get(keys[index]!);
          Object.assign(parent, {
            [name]: many ? (group ?? []) : (group?.[0] ?? null),
          });
        });
      });
    }
    for (const apply of attach) apply();
  }
}
