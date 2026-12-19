import type { DatabaseSession, DatabaseValue } from "stele-database";
import type { ColumnMap, InferColumns, Identifier, PrimaryKey } from "./column";
import { readValue } from "./conversion";
import type { Entity, EntityMetadata } from "./entity";

interface HookModel {
  readonly columns: ColumnMap;
  readonly prototype: Entity;
}

export interface HookContext {
  readonly db: DatabaseSession;
  readonly table: string;
}

type KeyContext<M extends HookModel> = HookContext & {
  readonly id: Identifier<M["columns"]>;
};
type Result = void | Promise<void>;

/** Use `satisfies EntityHooks<typeof User>` on a static hooks object. */
export interface EntityHooks<M extends HookModel> {
  beforeInsert?(
    values: Partial<InferColumns<M["columns"]>>,
    context: HookContext,
  ): Result;
  afterInsert?(entity: M["prototype"], context: HookContext): Result;
  beforeUpdate?(
    changes: Omit<
      Partial<InferColumns<M["columns"]>>,
      PrimaryKey<M["columns"]>
    >,
    context: KeyContext<M>,
  ): Result;
  afterUpdate?(entity: M["prototype"], context: KeyContext<M>): Result;
  beforeDelete?(id: Identifier<M["columns"]>, context: HookContext): Result;
  afterDelete?(count: number, context: KeyContext<M>): Result;
  afterLoad?(entity: M["prototype"], context: HookContext): Result;
}

const names = new Set<keyof EntityHooks<HookModel>>([
  "beforeInsert",
  "afterInsert",
  "beforeUpdate",
  "afterUpdate",
  "beforeDelete",
  "afterDelete",
  "afterLoad",
]);

export function inspectHooks(
  table: string,
  hooks: EntityHooks<HookModel> = {},
) {
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks))
    throw new TypeError(`Expected static hooks on ${table}`);
  const result = { ...hooks };
  for (const [name, hook] of Object.entries(result)) {
    if (!names.has(name as keyof typeof result) || typeof hook !== "function")
      throw new TypeError(`Invalid hook ${table}.${name}`);
  }
  return Object.freeze(result);
}

// Build a detached, property-keyed draft from just the mapped values or save diff.
export function draft(
  metadata: EntityMetadata,
  data: Record<string, DatabaseValue>,
) {
  const values: Record<string, ReturnType<typeof readValue>> = Object.create(
    null,
  );
  for (const column of Object.values(metadata.columns)) {
    if (Object.hasOwn(data, column.name))
      values[column.property] = readValue(
        metadata.table,
        column,
        data[column.name],
      );
  }
  return values;
}

export async function afterLoad(
  metadata: EntityMetadata,
  db: DatabaseSession,
  entities: readonly Entity[],
) {
  const { hooks, table } = metadata;
  if (!hooks.afterLoad) return;
  for (const entity of entities) await hooks.afterLoad(entity, { db, table });
}
