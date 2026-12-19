import { ConfigService } from "stele-core";
import { describe, expect, it } from "vitest";
import { BunSqlAdapter, DatabaseService, type DatabaseExecutor } from "../src";
import { engines } from "./engines";

it("initializes SQLite before a transaction used as the first operation", async () => {
  const connection = BunSqlAdapter.connect(":memory:");
  try {
    const result = await connection.transaction((tx) =>
      tx.query("PRAGMA foreign_keys"),
    );
    expect(result.rows).toEqual([{ foreign_keys: 1 }]);
  } finally {
    await connection.close();
  }
});

for (const [dialect, url] of engines) {
  if (!url) continue;

  describe(dialect, () => {
    it("returns database defaults and reuses the active transaction", async () => {
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      const table = "defaults_" + crypto.randomUUID().replaceAll("-", "");
      const key = {
        mysql: "INTEGER PRIMARY KEY AUTO_INCREMENT",
        postgres: "SERIAL PRIMARY KEY",
        sqlite: "INTEGER PRIMARY KEY",
      }[dialect];
      await db.start();
      try {
        await db.query(
          `CREATE TABLE ${table} (ref ${key}, label VARCHAR(20) DEFAULT 'new')`,
        );
        const row = await db.withTransaction(async (tx) => {
          return db.withTransaction(async (joined) => {
            expect(joined).toBe(tx);
            return joined.table(table).insertReturning({}, "ref");
          });
        });
        expect(row).toEqual({ ref: 1, label: "new" });
        expect(await db.table(table).first()).toEqual(row);
      } finally {
        try {
          await db.query(`DROP TABLE IF EXISTS ${table}`);
        } finally {
          await db.stop();
        }
      }
    });

    it("binds values and normalizes read and write counts", async () => {
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      await db.start();
      try {
        expect(db.dialect).toBe(dialect);
        const placeholder = dialect === "postgres" ? "$1" : "?";
        const table = "stele_" + crypto.randomUUID().replaceAll("-", "");
        await db.query(`CREATE TABLE ${table} (label VARCHAR(100))`);
        try {
          const label = "O'Brien'); -- ?";
          const insert = `INSERT INTO ${table} (label) VALUES (${placeholder})`;
          expect((await db.query(insert, [label])).count).toBe(1);
          const result = await db.query<{ label: string }>(
            `SELECT label FROM ${table} WHERE label = ${placeholder}`,
            [label],
          );
          expect(result.rows).toEqual([{ label }]);
          expect(result.count).toBe(1);
          expect((await db.query(`DELETE FROM ${table}`)).count).toBe(1);
          expect((await db.query(`DELETE FROM ${table}`)).count).toBe(0);
        } finally {
          await db.query(`DROP TABLE ${table}`);
        }
      } finally {
        await db.stop();
      }
    });

    it("shares the transaction with injected callers and isolates unrelated work", async () => {
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      const table = "stele_" + crypto.randomUUID().replaceAll("-", "");
      const read = () =>
        db.query<{ id: number }>(`SELECT id FROM ${table} ORDER BY id`);
      const insert = (executor: DatabaseExecutor, id: number) =>
        executor.query(
          `INSERT INTO ${table} VALUES (${dialect === "postgres" ? "$1" : "?"})`,
          [id],
        );

      await db.start();
      try {
        await db.query(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY)`);
        try {
          const ids = await db.transaction(async (tx) => {
            expect(tx.dialect).toBe(dialect);
            await insert(tx, 1);
            await insert(db, 2);
            return (await read()).rows.map((row) => row.id);
          });
          expect(ids).toEqual([1, 2]);

          const written = Promise.withResolvers<void>();
          const finish = Promise.withResolvers<void>();
          const rollback = db.transaction(async (tx) => {
            await insert(tx, 3);
            await insert(db, 4);
            written.resolve();
            await finish.promise;
            throw new Error("cancel changes");
          });
          await Promise.race([written.promise, rollback]);
          const outside = read();
          const independent = insert(db, 5);
          finish.resolve();
          await expect(rollback).rejects.toThrow("cancel changes");
          expect((await outside).rows.map((row) => row.id)).not.toContain(3);
          await independent;
          expect((await read()).rows).toEqual([
            { id: 1 },
            { id: 2 },
            { id: 5 },
          ]);

          await expect(
            db.transaction(async (tx) => {
              await insert(tx, 6);
              await insert(tx, 1);
            }),
          ).rejects.toThrow();
          expect((await read()).count).toBe(3);
        } finally {
          await db.query(`DROP TABLE ${table}`);
        }
      } finally {
        await db.stop();
      }
    });
  });
}
