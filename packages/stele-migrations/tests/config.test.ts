import { expect, it } from "vitest";
import { defineConfig } from "../src/config";

it("validates the inline ORM config without requiring the ORM package", () => {
  const orm = {
    directory: "./migrations",
    dialect: "postgres",
    entities: [],
  } as const;
  expect(defineConfig({ orm }).orm).toBe(orm);
  for (const invalid of [
    null,
    { ...orm, dialect: "unknown" },
    { ...orm, directory: " " },
    { ...orm, entities: [{}] },
    { ...orm, typo: true },
  ])
    expect(() => defineConfig({ orm: invalid as never })).toThrow(/orm/);
});
