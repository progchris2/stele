import { describe, expect, it, vi } from "vitest";
import { Column, Entity, EntityMapper, Relation } from "../src";

const resolve = vi.fn((): typeof Account => Account);
class Account extends Entity {
  static readonly table = "accounts";
  static readonly columns = {
    id: Column.integer().primary().autoIncrement(),
    label: Column.string(5).name("display_name"),
    active: Column.boolean().default(true),
    score: Column.float(),
    note: Column.text().nullable(),
    createdAt: Column.datetime().name("created_at").defaultNow(),
    parentId: Column.integer().name("parent_id").nullable(),
  };
  static readonly relations = {
    children: Relation.hasMany(resolve, "parentId"),
  };
  declare id: number;
  declare label: string;
  declare active: boolean;
  declare score: number;
  declare note: string | null;
  declare createdAt: Date;
  declare parentId: number | null;
  declare children?: Account[];
  #prefix = "User";
  local = "new";
  display() {
    return this.#prefix + " " + this.label;
  }
}

const row = Object.freeze({
  id: 1,
  display_name: "Ada",
  active: false,
  score: 1.75,
  note: null,
  created_at: "2024-02-29T23:30:00.123Z",
  parent_id: null,
});
const mapper = new EntityMapper(Account);

describe("EntityMapper", () => {
  it("checks INTEGER writes at both signed boundaries on server databases", () => {
    for (const dialect of ["mysql", "postgres"]) {
      const server = new EntityMapper(Account, dialect);
      for (const id of [-2147483648, 2147483647])
        expect(server.toRow({ id })).toEqual({ id });
      for (const id of [-2147483649, 2147483648]) {
        expect(() => server.toRow({ id })).toThrow(/accounts.id.*INTEGER/);
        expect(mapper.toRow({ id })).toEqual({ id });
        expect(server.toRow({ score: id })).toEqual({ score: id });
      }
      expect(server.toRow({ parentId: null })).toEqual({ parent_id: null });
    }
  });
  it("hydrates a real instance and writes only its mapped fields", () => {
    const source = {
      ...row,
      id: "1",
      active: 0n,
      score: "1.75e0",
      label: "unmapped",
      children: [row],
      local: "ignored",
      display: "ignored",
    };
    const account = mapper.hydrate(source);
    expect(account).toBeInstanceOf(Account);
    expect(account.display()).toBe("User Ada");
    expect(account.local).toBe("new");
    expect(account.children).toBeUndefined();
    expect(account).not.toHaveProperty("created_at");
    expect(account).toMatchObject({
      id: 1,
      label: "Ada",
      active: false,
      score: 1.75,
      createdAt: new Date(row.created_at),
      parentId: null,
    });
    account.children = [account];
    expect(mapper.toRow(account)).toEqual(row);
    expect(mapper.metadata).toBe(Account.metadata());
    expect(mapper.columnName("label")).toBe("display_name");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("preserves order and isolates instances and mutable dates", () => {
    const date = new Date(row.created_at);
    const input = { ...row, created_at: date };
    const accounts = mapper.hydrateMany([
      input,
      { ...input, id: 2n, active: "t" },
      input,
    ]);
    expect(accounts.map((a) => a.id)).toEqual([1, 2, 1]);
    expect(accounts[1]!.active).toBe(true);
    expect(accounts[0]).not.toBe(accounts[2]);
    accounts[0]!.createdAt.setTime(0);
    expect(date.toISOString()).toBe(row.created_at);
    expect(accounts[2]!.createdAt.toISOString()).toBe(row.created_at);
    expect(mapper.hydrateMany([])).toEqual([]);
  });

  it("keeps omitted fields distinct from explicit null or falsy data", () => {
    expect(mapper.hydrate({ ...row, active: "FALSE" }).active).toBe(false);
    expect(
      mapper.toRow({ active: false, score: 0, label: "", note: null }),
    ).toEqual({ active: false, score: 0, display_name: "", note: null });
    expect(mapper.toRow({ parentId: 0 })).toEqual({ parent_id: 0 });
    expect(mapper.toRow({})).toEqual({});
    expect(
      mapper.hydrate({ ...row, id: 0n, active: "0", parent_id: "0" }),
    ).toMatchObject({ id: 0, active: false, parentId: 0 });
  });

  it("uses only stored data properties without invoking accessors", () => {
    const get = vi.fn(() => "Ada");
    const input = Object.defineProperty({ ...row }, "display_name", { get });
    const output = Object.defineProperty({ label: "Ada" }, "label", { get });
    expect(() => mapper.hydrate(input)).toThrow("accounts.display_name");
    expect(() => mapper.toRow(output)).toThrow("accounts.label");
    expect(get).not.toHaveBeenCalled();
  });

  it("rejects incomplete rows before constructing a partially valid entity", () => {
    const created = vi.fn();
    class CheckedAccount extends Account {
      constructor() {
        super();
        created();
      }
    }
    const checked = new EntityMapper(CheckedAccount);
    const { note, ...withoutNote } = row;
    expect(note).toBeNull();
    expect(() => checked.hydrate(withoutNote)).toThrow(
      "Missing column accounts.note",
    );
    expect(() => checked.hydrate(Object.create(row))).toThrow(
      "Missing column accounts.id",
    );
    expect(() => checked.hydrate({ ...row, display_name: undefined })).toThrow(
      "accounts.display_name",
    );
    expect(created).not.toHaveBeenCalled();
    checked.hydrate(row);
    expect(created).toHaveBeenCalledTimes(1);
  });

  it("checks raw values without silently coercing invalid data or printing it", () => {
    const invalid = {
      id: [
        null,
        1.2,
        "",
        true,
        9007199254740992n,
        "9007199254740993",
        "1.5",
        " 1",
      ],
      display_name: ["123456", 42, false],
      note: [false, 42, undefined],
      active: ["no", 2, "", null],
      score: ["1.2x", "0xff", "Infinity", "1e999", NaN, true],
      created_at: [
        0,
        "2023-02-29 12:00:00",
        "2024-02-29T24:00:00Z",
        "2024-02-29T12:00:00+02:60",
        "not a date",
        new Date(NaN),
      ],
    };
    for (const [name, values] of Object.entries(invalid)) {
      for (const value of values)
        expect(() => mapper.hydrate({ ...row, [name]: value })).toThrow(
          "accounts." + name,
        );
    }
    expect(() => mapper.hydrate({ ...row, id: "secret" })).toThrow(
      /^Invalid integer value reading accounts.id$/,
    );
  });

  it("only writes valid entity types and known properties", () => {
    // @ts-expect-error The API accepts a boolean rather than a database encoding.
    expect(() => mapper.toRow({ active: 1 })).toThrow("accounts.active");
    // @ts-expect-error An explicit undefined is not a bound value.
    expect(() => mapper.toRow({ note: undefined })).toThrow("accounts.note");
    // @ts-expect-error Physical names are invalid in entity input.
    expect(() => mapper.toRow({ created_at: row.created_at })).toThrow(
      "Unknown property",
    );
    // @ts-expect-error Relations are not mapped columns.
    expect(() => mapper.columnName("children")).toThrow("Unknown property");
    expect(() => mapper.toRow({ id: 2.5 })).toThrow("accounts.id");
    expect(() => mapper.toRow({ score: Infinity })).toThrow("accounts.score");
    expect(() => mapper.toRow({ label: "abcdef" })).toThrow("accounts.label");
    expect(() => mapper.toRow({ createdAt: new Date(NaN) })).toThrow(
      "accounts.createdAt",
    );
    expect(() => new EntityMapper(Account, "other")).toThrow("dialect");
  });

  it("handles UTC instants, explicit offsets and SQL fractional seconds", () => {
    const instant = new Date(row.created_at);
    for (const value of [
      "2024-02-29 23:30:00.123456",
      "2024-03-01T01:30:00.123+02:00",
      "2024-02-29 19:30:00.123-04",
      "2024-03-01T05:00:00.123+0530",
    ]) {
      expect(mapper.hydrate({ ...row, created_at: value }).createdAt).toEqual(
        instant,
      );
    }
    expect(
      mapper
        .hydrate({ ...row, created_at: "2024-02-29 23:30:00" })
        .createdAt.toISOString(),
    ).toBe("2024-02-29T23:30:00.000Z");
    const mysql = new EntityMapper(Account, "mysql");
    expect(mysql.toRow({ createdAt: instant })).toEqual({
      created_at: "2024-02-29 23:30:00.123",
    });
    expect(
      new EntityMapper(Account, "postgres").toRow({ createdAt: instant }),
    ).toEqual({ created_at: row.created_at });
    expect(() =>
      mysql.toRow({ createdAt: new Date("0999-01-01T00:00:00Z") }),
    ).toThrow("MySQL");
  });
});
