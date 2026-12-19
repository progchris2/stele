import { type Inject, Service } from "stele-core";
import {
  DatabaseService,
  Repository,
  type DatabaseSession,
  type DatabaseValue,
  type Page,
} from "stele-database";
import type {
  ColumnMap,
  InferColumns,
  PrimaryKey as Key,
  Identifier as Id,
} from "./column";
import { draft } from "./hooks";
import { readValue, writeValue } from "./conversion";
import type { Entity, EntityClass } from "./entity";
import { EntityMapper } from "./entity-mapper";
import {
  RelationLoader,
  type ReadOptions,
  type RelationPath,
} from "./relation-loader";

type Model<E extends Entity> = EntityClass & (new () => E);
// Infer the static schema from the repository receiver, even inside custom methods.
type Source<E extends Entity, M extends Model<E>> = EntityRepository<E> & {
  readonly entity: M;
};
type Fields<C extends ColumnMap> = Partial<InferColumns<C>>;
type Row = Record<string, DatabaseValue>;

class Rows extends Repository<Row, string> {
  constructor(
    db: DatabaseSession,
    readonly table: { name: string; primaryKey: string },
  ) {
    super(db);
  }
}

/** SQL stays in the generic repository. This layer speaks entity properties. */
export abstract class EntityRepository<E extends Entity> extends Service {
  static readonly inject = [DatabaseService] as const satisfies Inject<
    typeof EntityRepository
  >;
  abstract readonly entity: Model<E>;
  private readonly snapshots = new WeakMap<E, Row>();
  private mapping?: EntityMapper<Model<E>>;

  constructor(protected readonly db: DatabaseSession) {
    super();
  }

  protected get mapper() {
    return (this.mapping ??= new EntityMapper<Model<E>>(
      this.entity,
      this.db.dialect,
    ));
  }

  private rows(session = this.db) {
    const { table, primaryKey } = this.mapper.metadata;
    return new Rows(session, { name: table, primaryKey: primaryKey.name });
  }

  protected query() {
    return this.db.table<Row>(this.mapper.metadata.table);
  }

  protected hydrate(row: Row): E {
    const entity = this.mapper.hydrate(row);
    this.snapshots.set(entity, this.mapper.toRow(entity));
    return entity;
  }

  private key(id: unknown) {
    const { table, primaryKey } = this.mapper.metadata;
    return writeValue(table, primaryKey, id, this.db.dialect);
  }

  private loader(options?: { readonly with: readonly string[] }) {
    return new RelationLoader(
      this.db,
      this.entity,
      options === undefined ? [] : options.with,
    );
  }

  async load<
    M extends Model<E>,
    T extends E | readonly E[],
    const P extends string,
  >(
    this: Source<E, M>,
    input: T,
    ...paths: [P & RelationPath<M, P>, ...(P & RelationPath<M, P>)[]]
  ): Promise<T> {
    return this.loader({ with: paths }).load(input);
  }

  async findById<M extends Model<E>, const P extends string = never>(
    this: Source<E, M>,
    id: Id<M["columns"]>,
    options?: ReadOptions<M, P>,
  ): Promise<E | undefined> {
    const loader = this.loader(options);
    const row = await this.rows().findById(this.key(id));
    return row && loader.read(this.hydrate(row));
  }

  async findAll<M extends Model<E>, const P extends string = never>(
    this: Source<E, M>,
    options?: ReadOptions<M, P>,
  ): Promise<E[]> {
    const loader = this.loader(options);
    return loader.read(
      (await this.rows().findAll()).map((row) => this.hydrate(row)),
    );
  }

  async findBy<M extends Model<E>, const P extends string = never>(
    this: Source<E, M>,
    criteria: Fields<M["columns"]>,
    options?: ReadOptions<M, P>,
  ): Promise<E[]> {
    const loader = this.loader(options);
    const rows = await this.rows().findBy(this.mapper.toRow(criteria));
    return loader.read(rows.map((row) => this.hydrate(row)));
  }

  async findOneBy<M extends Model<E>, const P extends string = never>(
    this: Source<E, M>,
    criteria: Fields<M["columns"]>,
    options?: ReadOptions<M, P>,
  ): Promise<E | undefined> {
    const loader = this.loader(options);
    const row = await this.rows().findOneBy(this.mapper.toRow(criteria));
    return row && loader.read(this.hydrate(row));
  }

  async count<M extends Model<E>>(
    this: Source<E, M>,
    criteria?: Fields<M["columns"]>,
  ): Promise<number> {
    return this.rows().count(
      criteria === undefined ? undefined : this.mapper.toRow(criteria),
    );
  }

  async paginate<M extends Model<E>, const P extends string = never>(
    this: Source<E, M>,
    page: number,
    perPage = 20,
    options?: ReadOptions<M, P>,
  ): Promise<Page<E>> {
    const loader = this.loader(options);
    const result = await this.rows().paginate(page, perPage);
    const data = await loader.read(result.data.map((row) => this.hydrate(row)));
    return { ...result, data };
  }

  private write<T>(work: (rows: Rows, db: DatabaseSession) => Promise<T>) {
    return this.db instanceof DatabaseService
      ? this.db.withTransaction((tx) => work(this.rows(tx), tx))
      : work(this.rows(), this.db);
  }

  private validateInsert(data: Row) {
    const { table, columns } = this.mapper.metadata;
    for (const column of Object.values(columns)) {
      if (Object.hasOwn(data, column.name)) {
        if (column.autoIncrement)
          throw new TypeError("Cannot supply an auto-increment key");
      } else if (!column.nullable && !column.autoIncrement && !column.default) {
        throw new TypeError(
          `Missing required field ${table}.${column.property}`,
        );
      } else if (
        column.primary &&
        !column.autoIncrement &&
        this.db.dialect === "mysql"
      ) {
        throw new TypeError(
          `MySQL requires an explicit key for ${table}.${column.property}`,
        );
      }
    }
  }

  async create<M extends Model<E>>(
    this: Source<E, M>,
    values: E | Fields<M["columns"]>,
  ): Promise<E> {
    const data = this.mapper.toRow(values);
    const { hooks, table, primaryKey } = this.mapper.metadata;
    if (!hooks.beforeInsert) this.validateInsert(data);
    else if (primaryKey.autoIncrement && Object.hasOwn(data, primaryKey.name))
      throw new TypeError("Cannot supply an auto-increment key");
    return this.write(async (rows, db) => {
      let insert = data;
      if (hooks.beforeInsert) {
        const fields = draft(this.mapper.metadata, data);
        await hooks.beforeInsert(fields, { db, table });
        insert = this.mapper.toRow(fields);
        this.validateInsert(insert);
      }
      const entity = this.hydrate(await rows.createReturning(insert));
      if (hooks.afterInsert) await hooks.afterInsert(entity, { db, table });
      return entity;
    });
  }

  async update<M extends Model<E>>(
    this: Source<E, M>,
    id: Id<M["columns"]>,
    changes: Fields<M["columns"]> & { [K in Key<M["columns"]>]?: never },
  ): Promise<E | undefined> {
    const key = this.key(id);
    const data = this.mapper.toRow(changes);
    return this.write((rows, db) => this.updateAndRead(rows, db, key, data));
  }

  private hookId(key: DatabaseValue) {
    const { table, primaryKey } = this.mapper.metadata;
    return readValue(table, primaryKey, key)!;
  }

  private async updateAndRead(
    rows: Rows,
    db: DatabaseSession,
    key: DatabaseValue,
    data?: Row,
  ) {
    const { table, hooks, primaryKey } = this.mapper.metadata;
    if (data) {
      let update = data;
      if (hooks.beforeUpdate) {
        if (Object.hasOwn(data, primaryKey.name))
          throw new TypeError("Cannot update the primary key");
        const changes = draft(this.mapper.metadata, data);
        await hooks.beforeUpdate(changes, { db, table, id: this.hookId(key) });
        update = this.mapper.toRow(changes);
      }
      await rows.update(key, update);
    }
    const row = await rows.findById(key);
    if (!row) return undefined;
    const entity = this.hydrate(row);
    if (data && hooks.afterUpdate)
      await hooks.afterUpdate(entity, { db, table, id: this.hookId(key) });
    return entity;
  }

  async delete<M extends Model<E>>(
    this: Source<E, M>,
    id: Id<M["columns"]>,
  ): Promise<number> {
    const key = this.key(id);
    const { table, hooks } = this.mapper.metadata;
    if (!hooks.beforeDelete && !hooks.afterDelete)
      return this.rows().delete(key);
    return this.write(async (rows, db) => {
      if (hooks.beforeDelete)
        await hooks.beforeDelete(this.hookId(key), { db, table });
      const count = await rows.delete(key);
      if (count && hooks.afterDelete)
        await hooks.afterDelete(count, { db, table, id: this.hookId(key) });
      return count;
    });
  }

  async save(entity: E): Promise<E> {
    if (!(entity instanceof this.entity))
      throw new TypeError("Expected a matching entity instance");
    const original = this.snapshots.get(entity);
    if (!original) return this.create(entity);
    const values = this.mapper.toRow(entity);
    const { name } = this.mapper.metadata.primaryKey;
    const key = original[name];
    if (key == null || values[name] !== key)
      throw new TypeError("Cannot update the primary key");
    const changes = Object.fromEntries(
      Object.entries(values).filter(
        ([field, value]) => original[field] !== value,
      ),
    );
    return this.write(async (rows, db) => {
      const data = Object.keys(changes).length ? changes : undefined;
      const saved = await this.updateAndRead(rows, db, key, data);
      if (!saved) throw new Error("Cannot save a deleted entity");
      return saved;
    });
  }
}
