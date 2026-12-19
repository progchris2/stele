import { describe, expect, it, vi } from "vitest";
import { Column, Entity, Relation, type InferColumns } from "../src";

describe("entity metadata", () => {
  it("inspects declarations without building an entity or applying defaults", () => {
    class Account extends Entity {
      static readonly table = "accounts";
      static readonly columns = {
        id: Column.integer().primary().autoIncrement(),
        email: Column.string(100).unique(),
        active: Column.boolean().default(false),
        bio: Column.text().nullable().default(null),
        createdAt: Column.datetime().name("created_at").defaultNow(),
      };
      declare id: number;
      declare email: string;
      declare active: boolean;
      declare bio: string | null;
      declare createdAt: Date;

      constructor() {
        super();
        throw new Error("Inspection must not call constructors");
      }

      isEnabled() {
        return this.active;
      }
    }

    const metadata = Account.metadata();
    expect(metadata.table).toBe("accounts");
    expect(metadata.primaryKey).toBe(metadata.columns.id);
    expect(metadata.primaryKey).toMatchObject({
      property: "id",
      name: "id",
      type: "integer",
      primary: true,
      autoIncrement: true,
      nullable: false,
    });
    expect(metadata.columns.email).toMatchObject({
      length: 100,
      unique: true,
      type: "string",
    });
    expect(metadata.columns.active.default).toEqual({
      kind: "value",
      value: false,
    });
    expect(metadata.columns.bio.default).toEqual({
      kind: "value",
      value: null,
    });
    expect(metadata.columns.createdAt).toMatchObject({
      property: "createdAt",
      name: "created_at",
      default: { kind: "now" },
    });
    expect(metadata.columns).not.toHaveProperty("isEnabled");
    expect(JSON.parse(JSON.stringify(metadata.columns))).toEqual(
      metadata.columns,
    );
  });

  it("caches immutable snapshots per class, including classes with the same name", () => {
    function definition() {
      return class Label extends Entity {
        static readonly table = "labels";
        static readonly columns = {
          code: Column.string(10).primary(),
          title: Column.text().default(""),
        };
        declare code: string;
        declare title: string;
      };
    }
    const Label = definition();
    const meta = Label.metadata();
    Label.columns.title = Column.text();
    expect(meta.columns.title.default).toEqual({ kind: "value", value: "" });
    expect(meta.primaryKey.property).toBe("code");
    expect(Label.metadata()).toBe(meta);
    expect(definition().metadata()).not.toBe(meta);
    for (const entry of [
      meta,
      meta.columns,
      meta.columns.title,
      meta.columns.title.default,
      meta.relations,
    ]) {
      expect(Object.isFrozen(entry)).toBe(true);
    }
  });

  it("defers relation resolution, including a self-reference", () => {
    const resolve = vi.fn((): typeof Folder => Folder);
    class Folder extends Entity {
      static readonly table = "folders";
      static readonly columns = {
        id: Column.integer().primary(),
        parentId: Column.integer().nullable().name("parent_id"),
      };
      static readonly relations = {
        children: Relation.hasMany(resolve, "parentId"),
      };
      declare id: number;
      declare parentId: number | null;
      declare children?: Folder[];
    }
    const { children } = Folder.metadata().relations;
    expect(resolve).not.toHaveBeenCalled();
    expect(children.kind).toBe("hasMany");
    expect(children.foreignKey).toBe("parentId");
    expect(children.target()).toBe(Folder);
    expect(children.target()).toBe(Folder);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(children)).toBe(true);
  });

  it("rejects unknown foreign keys on the target when resolved", () => {
    class Note extends Entity {
      static readonly table = "notes";
      static readonly columns = { id: Column.integer().primary() };
      declare id: number;
    }
    // @ts-expect-error Runtime protection for untyped consumers.
    const relation = Relation.hasMany(() => Note, "missing");
    expect(() => relation.target()).toThrow("notes.missing");
    // @ts-expect-error A hasOne key lives on the target.
    expect(() => Relation.hasOne(() => Note, "missing").target()).toThrow(
      "notes.missing",
    );
  });

  it("checks belongsTo keys on the declaring class without resolving the target", () => {
    const resolve = vi.fn((): typeof Item => Item);
    class Item extends Entity {
      static readonly table = "items";
      static readonly columns = { id: Column.integer().primary() };
      static readonly relations = {
        owner: Relation.belongsTo(resolve, "ownerId"),
      };
      declare id: number;
    }
    expect(() => Item.metadata()).toThrow("items.ownerId");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects ambiguous or invalid schema declarations", () => {
    const id = Column.integer().primary();
    function read(columns: unknown, relations: unknown = {}, table = "users") {
      class Model extends Entity {
        static readonly table = table;
        static readonly columns = columns;
        static readonly relations = relations;
      }
      return Reflect.apply(Entity.metadata, Model, []);
    }
    expect(() => read({ id }, {}, "bad table")).toThrow("table identifier");
    expect(() => read(undefined)).toThrow("static columns");
    expect(() => read({})).toThrow("Missing primary key");
    expect(() => read({ id, key: id })).toThrow("Multiple primary keys");
    expect(() => read({ id, label: Column.text().name("ID") })).toThrow(
      "Duplicate column",
    );
    expect(() => read({ id, label: Column.text().name("label;") })).toThrow(
      "column identifier",
    );
    expect(() => read({ id, saved: Column.integer().autoIncrement() })).toThrow(
      "requires a primary key",
    );
    expect(() => read({ id, value: "text" })).toThrow("Expected Column");
    expect(() => read({ id, constructor: Column.text() })).toThrow("conflicts");
    expect(() => read({ id }, { id: null })).toThrow("conflicts with column");
    expect(() => read({ id }, { posts: {} })).toThrow("Expected Relation");
    expect(() => read({ id }, null)).toThrow("static relations");
  });
});

describe("columns", () => {
  it("derives new declarations without mutating a shared base", () => {
    const text = Column.string();
    const name = text.name("display_name").unique().nullable();
    expect(text.options).toEqual({
      type: "string",
      length: 255,
      primary: false,
      nullable: false,
      unique: false,
      autoIncrement: false,
    });
    expect(name.options).toMatchObject({
      name: "display_name",
      nullable: true,
      unique: true,
    });
    expect(Object.isFrozen(text)).toBe(true);
    expect(Object.isFrozen(text.options)).toBe(true);
    const date = new Date("2026-01-02T03:04:05Z");
    const columns = {
      created: Column.datetime().default(date),
      weight: Column.float().default(1.5),
      amount: Column.integer().default(0),
    };
    const values: InferColumns<typeof columns> = {
      created: date,
      weight: 1.5,
      amount: 0,
    };
    values.created.setTime(0);
    expect(columns.created.options.default).toEqual({
      kind: "value",
      value: "2026-01-02T03:04:05.000Z",
    });
    expect(columns.weight.options.default).toEqual({
      kind: "value",
      value: 1.5,
    });
    expect(columns.amount.options.default).toEqual({ kind: "value", value: 0 });
  });

  it("validates length, nullability and default strategies in either order", () => {
    for (const length of [0, -1, 1.5, Infinity])
      expect(() => Column.string(length)).toThrow(RangeError);
    expect(() => Column.string(2).default("abc")).toThrow("Invalid default");
    expect(() => Column.integer().default(3.2)).toThrow("Invalid default");
    expect(() => Column.float().default(NaN)).toThrow("Invalid default");
    expect(() => Column.datetime().default(new Date(NaN))).toThrow(
      "Invalid default",
    );
    expect(() => Column.integer().primary().nullable()).toThrow("nullable");
    expect(() => Column.integer().nullable().primary()).toThrow("nullable");
    expect(() => Column.integer().default(1).autoIncrement()).toThrow(
      "Auto-increment",
    );
    expect(() => Column.integer().autoIncrement().default(1)).toThrow(
      "generation",
    );
    expect(() => Column.datetime().defaultNow().default(new Date())).toThrow(
      "generation",
    );
    // @ts-expect-error JavaScript callers are checked too.
    expect(() => Column.string().autoIncrement()).toThrow("Auto-increment");
    // @ts-expect-error JavaScript callers are checked too.
    expect(() => Column.boolean().defaultNow()).toThrow("datetime");
    // @ts-expect-error JavaScript callers are checked too.
    expect(() => Column.boolean().default("yes")).toThrow("Invalid default");
  });
});
