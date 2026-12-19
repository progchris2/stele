import { BunSqlAdapter, QueryBuilder } from "stele-database";
import { expect, it } from "vitest";
import { Column, Entity, EntityMapper } from "../src";

const engines = [
  ["sqlite", "sqlite://:memory:", "TEXT"],
  ["postgres", process.env.STELE_TEST_POSTGRES_URL, "TIMESTAMPTZ"],
  ["mysql", process.env.STELE_TEST_MYSQL_URL, "DATETIME(3)"],
] as const;

for (const [dialect, url, timestamp] of engines) {
  if (!url) continue;

  it(`round-trips the six column types and database defaults on ${dialect}`, async () => {
    class Sample extends Entity {
      static readonly table =
        "stele_" + crypto.randomUUID().replaceAll("-", "");
      static readonly columns = {
        id: Column.integer().primary(),
        label: Column.string(50),
        note: Column.text().nullable(),
        ratio: Column.float(),
        enabled: Column.boolean().default(true),
        createdAt: Column.datetime().name("created_at"),
      };
      declare id: number;
      declare label: string;
      declare note: string | null;
      declare ratio: number;
      declare enabled: boolean;
      declare createdAt: Date;

      title() {
        return this.label.toUpperCase();
      }
    }

    const connection = BunSqlAdapter.connect(url);
    try {
      expect(connection.dialect).toBe(dialect);
      const mapper = new EntityMapper(Sample, connection.dialect);
      const { table } = mapper.metadata;
      await connection.query(`CREATE TABLE ${table} (
        id INTEGER PRIMARY KEY, label VARCHAR(50) NOT NULL, note TEXT,
        ratio DOUBLE PRECISION NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at ${timestamp} NOT NULL
      )`);
      try {
        const samples = QueryBuilder.from(connection, table);
        const createdAt = new Date("2026-03-29T01:45:24.531Z");
        const values = {
          id: 1,
          label: "O'Brien",
          note: null,
          ratio: 0.125,
          createdAt,
        };
        await samples.insert(mapper.toRow(values));
        const entity = mapper.hydrate((await samples.first())!);
        expect(entity).toBeInstanceOf(Sample);
        expect(entity).toMatchObject({ ...values, enabled: true });
        expect(entity.title()).toBe("O'BRIEN");
        await samples
          .where("id", 1)
          .update(mapper.toRow({ enabled: false, ratio: 0, note: "" }));
        const [updated] = mapper.hydrateMany(await samples.get());
        expect(updated).toMatchObject({
          ...values,
          enabled: false,
          ratio: 0,
          note: "",
        });
        expect(mapper.toRow(updated!)).toEqual(
          mapper.toRow({ ...values, enabled: false, ratio: 0, note: "" }),
        );
      } finally {
        await connection.query(`DROP TABLE ${table}`);
      }
    } finally {
      await connection.close();
    }
  });
}
