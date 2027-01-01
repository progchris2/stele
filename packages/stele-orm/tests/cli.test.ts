import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { expect, it, type TestContext } from "vitest";

const bin = fileURLToPath(new URL("../bin/stele-orm.ts", import.meta.url));
const orm = fileURLToPath(new URL("../src/index.ts", import.meta.url));
async function setup(
  { onTestFinished }: TestContext,
  dialect = "sqlite",
  serverUrl?: string,
) {
  const cwd = await mkdtemp(join(tmpdir(), "stele-cli-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const config = join(cwd, "stele-orm.config.ts");
  const url = serverUrl ?? "sqlite://" + join(cwd, "app.sqlite");
  const root = join(cwd, "migrations", dialect);
  async function schema(revision: number) {
    await writeFile(
      config,
      `
      import {Entity, Column} from ${JSON.stringify(orm)};
      class Item extends Entity {
        static readonly table="items";
        static readonly columns={
          id:Column.integer().primary(),
          title:Column.string().default("It's a; test")${revision === 4 ? ".index()" : ""},
          ${revision === 2 ? "memo:Column.text().nullable()," : revision === 3 ? "memo:Column.text()," : ""}
        };
      }
      class Second extends Entity {
        static readonly table="others";
        static readonly columns={id:Column.integer().primary()};
      }
      export default { directory:"migrations",dialect:"${dialect}",entities:[Item,Second] };
    `,
    );
  }
  await schema(1);
  function run(args: string, success = true, database = url) {
    const proc = Bun.spawnSync([process.execPath, bin, ...args.split(" ")], {
      cwd,
      env: { ...process.env, DATABASE_URL: database },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = proc.stdout.toString() + proc.stderr.toString();
    if (success) expect(proc.exitCode, output).toBe(0);
    else expect(proc.exitCode, output).not.toBe(0);
    return output;
  }
  return { run, root, url, schema, cwd, config };
}

// These URLs must point to separate, empty test databases. Ordinary adapter
// tests share a database and must never touch a project's migration history.
const servers = [
  ["postgres", process.env.STELE_TEST_MIGRATION_POSTGRES_URL],
  ["mysql", process.env.STELE_TEST_MIGRATION_MYSQL_URL],
] as const;
for (const [dialect, url] of servers) {
  if (!url) continue;
  it(
    "runs the CLI on a disposable " + dialect + " database",
    async (context) => {
      const { run, root, schema } = await setup(context, dialect, url);
      const db = new SQL(url);
      try {
        const current =
          dialect === "postgres" ? "current_schema()" : "database()";
        const tables = await db.unsafe(
          `SELECT table_name FROM information_schema.tables WHERE table_schema=${current} AND table_name IN ('items','others','stele_migrations')`,
        );
        expect(tables).toHaveLength(0);
        try {
          run("migration:generate init");
          await schema(2);
          run("migration:generate memo");
          expect(run("migration:status")).toContain("pending");
          const held = await db.reserve();
          try {
            if (dialect === "postgres")
              await held`SELECT pg_advisory_lock(hashtext('stele_migrations'))`;
            else
              await held`SELECT GET_LOCK(LEFT(CONCAT('stele:',DATABASE()),64),0)`;
            expect(run("migration:up", false)).toMatch(/another migration/i);
          } finally {
            if (dialect === "postgres")
              await held`SELECT pg_advisory_unlock(hashtext('stele_migrations'))`;
            else
              await held`SELECT RELEASE_LOCK(LEFT(CONCAT('stele:',DATABASE()),64))`;
            held.release();
          }
          expect(run("migration:up")).toContain("000002_memo");
          expect(run("migration:status")).toMatch(/applied.*000002_memo/);
          await db.unsafe("INSERT INTO items(id) VALUES(1)");
          expect((await db.unsafe("SELECT title FROM items"))[0].title).toBe(
            "It's a; test",
          );
          run("migration:down --yes");
          expect(
            await db.unsafe("SELECT * FROM stele_migrations"),
          ).toHaveLength(1);
          await writeFile(
            join(root, "000002_memo", "up.sql"),
            "ALTER TABLE items ADD COLUMN memo TEXT; INSERT INTO items(missing_field) VALUES(1);",
          );
          expect(run("migration:up", false)).toContain("000002_memo");
          if (dialect === "mysql") {
            expect(run("migration:status", false)).toContain("Interrupted");
            expect(run("migration:up", false)).toContain("Interrupted");
          } else {
            expect(run("migration:status")).toMatch(/pending.*000002_memo/);
            expect(
              (await db.unsafe("SELECT * FROM items"))[0],
            ).not.toHaveProperty("memo");
          }
        } finally {
          for (const table of ["items", "others", "stele_migrations"])
            await db.unsafe("DROP TABLE IF EXISTS " + table);
        }
      } finally {
        await db.close();
      }
    },
    20000,
  );
}

it("generates offline, tracks hashes and rolls back only confirmed steps", async (context) => {
  const { run, root, url, schema, cwd } = await setup(context);
  expect(run("migration:generate init", true, "")).toContain("000001_init");
  expect(run("migration:generate same", true, "")).toMatch(/no changes/i);
  await schema(2);
  run("migration:generate add_memo", true, "");
  expect(run("migration:status")).toMatch(/pending.*000001_init/);
  expect(await readdir(cwd)).not.toContain("app.sqlite");
  const db = new SQL(url);
  try {
    expect(
      await db.unsafe(
        "SELECT name FROM sqlite_master WHERE name='stele_migrations'",
      ),
    ).toHaveLength(0);
    run("migration:up --steps 1");
    expect(run("migration:status")).toMatch(
      /applied.*000001_init[\s\S]*pending.*000002_add_memo/,
    );
    await db.unsafe("INSERT INTO items(id) VALUES (1)");
    expect((await db.unsafe("SELECT title FROM items"))[0].title).toBe(
      "It's a; test",
    );
    run("migration:up");
    expect(run("migration:up")).toMatch(/up to date/i);
    const entries = await db.unsafe(
      "SELECT * FROM stele_migrations ORDER BY version",
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      name: "init",
      version: 1,
      checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
      applied_at: expect.any(String),
    });
    expect(run("migration:down", false)).toContain("--yes");
    run("migration:down --yes");
    expect(await db.unsafe("SELECT * FROM stele_migrations")).toHaveLength(1);
    expect((await db.unsafe("SELECT * FROM items"))[0]).not.toHaveProperty(
      "memo",
    );
    run("migration:up");
    for (const name of ["up.sql", "down.sql", "schema.json"]) {
      const path = join(root, "000001_init", name);
      const content = await readFile(path, "utf8");
      await writeFile(path, content + "\n");
      expect(run("migration:status", false)).toMatch(/modified|checksum/i);
      expect(run("migration:down --yes", false)).toMatch(/modified|checksum/i);
      await writeFile(path, content);
    }
    run("migration:down --yes --steps 2");
    expect(await db.unsafe("SELECT * FROM stele_migrations")).toHaveLength(0);
    expect(
      await db.unsafe(
        "SELECT name FROM sqlite_master WHERE name IN ('items','others')",
      ),
    ).toHaveLength(0);
  } finally {
    await db.close();
  }
});

it("requires review of both directions before indexing an existing table", async (context) => {
  const { run, root, url, schema } = await setup(context);
  run("migration:generate init");
  run("migration:up");
  const db = new SQL(url);
  try {
    await db.unsafe("INSERT INTO items(id) VALUES(1)");
    await schema(4);
    run("migration:generate lookup");
    const path = join(root, "000002_lookup");
    expect(run("migration:status")).toMatch(/review.*000002_lookup/);
    expect(run("migration:up", false)).toMatch(/review/i);
    expect(run("migration:generate duplicate", false)).toMatch(/pending/i);
    await rename(join(path, "schema.pending.json"), join(path, "schema.json"));
    for (const [file, command] of [
      ["up.sql", "CREATE INDEX"],
      ["down.sql", "DROP INDEX"],
    ] as const) {
      expect(run("migration:up", false)).toMatch(/review/i);
      const sql = await readFile(join(path, file), "utf8");
      expect(sql).toContain(command);
      expect(sql).toContain("TODO Review index");
      await writeFile(
        join(path, file),
        sql.replace(/^-- (INCOMPLETE|TODO).*$/gm, ""),
      );
    }
    const indexes = () => db.unsafe("PRAGMA index_list(items)");
    expect(await indexes()).toHaveLength(0);
    run("migration:up");
    expect(await indexes()).toHaveLength(1);
    expect(run("migration:generate same")).toMatch(/no changes/i);
    run("migration:down --yes");
    expect(await indexes()).toHaveLength(0);
    expect(await db.unsafe("SELECT id FROM items")).toHaveLength(1);
  } finally {
    await db.close();
  }
});

it("blocks unreviewed changes and rolls back the full SQLite batch on error", async (context) => {
  const { run, root, url, schema } = await setup(context);
  run("migration:generate init");
  await schema(3);
  run("migration:generate required");
  expect(run("migration:status")).toMatch(/review.*000002_required/);
  expect(run("migration:up", false)).toMatch(/review|pending/i);
  const path = join(root, "000002_required");
  await rename(join(path, "schema.pending.json"), join(path, "schema.json"));
  expect(run("migration:up", false)).toMatch(/incomplete|review/i);
  await writeFile(
    join(path, "up.sql"),
    "ALTER TABLE items ADD COLUMN memo TEXT NOT NULL; INSERT INTO missing VALUES (1);",
  );
  await writeFile(
    join(path, "down.sql"),
    "ALTER TABLE items DROP COLUMN memo;",
  );
  expect(run("migration:up", false)).toContain("000002_required");
  const db = new SQL(url);
  try {
    expect(
      await db.unsafe("SELECT name FROM sqlite_master WHERE name='items'"),
    ).toHaveLength(0);
  } finally {
    await db.close();
  }
  expect(run("migration:status")).toMatch(/pending.*000001_init/);
  run("migration:up --steps 1");
  await rm(path, { recursive: true });
  await rm(join(root, "000001_init"), { recursive: true });
  expect(run("migration:up", false)).toMatch(/missing/i);
});

it("validates arguments, database and config paths before execution", async (context) => {
  const { run, cwd, config } = await setup(context);
  expect(run("--help")).toContain("migration:status");
  for (const args of [
    "migration:up --steps 0",
    "migration:down --yes --steps -1",
    "migration:up --steps 1.5",
    "migration:status --yes",
    "migration:generate",
    "migration:reset",
  ])
    run(args, false);
  expect(run("migration:up", false, "")).toMatch(/DATABASE_URL/);
  const error = run(
    "migration:status",
    false,
    "postgres://user:secret@localhost/app",
  );
  expect(error).toMatch(/dialect/i);
  expect(error).not.toContain("secret");
  const other = join(cwd, "config");
  await mkdir(other);
  await writeFile(join(other, "other.ts"), await readFile(config));
  run("migration:generate test --config config/other.ts");
  expect(await readdir(join(other, "migrations", "sqlite"))).toContain(
    "000001_test",
  );
});

it("rejects manual transaction control before it can commit an incomplete batch", async (context) => {
  const { run, root, cwd } = await setup(context);
  run("migration:generate init");
  const path = join(root, "000001_init", "up.sql");
  const sql = await readFile(path, "utf8");
  await writeFile(path, sql + "\n/* manual */ COMMIT;\n");
  expect(run("migration:up", false)).toMatch(/transaction control/i);
  expect(await readdir(cwd)).not.toContain("app.sqlite");
});

it("prefers inline orm, honors explicit files and falls back only when absent", async (context) => {
  const { run, cwd } = await setup(context);
  const file = join(cwd, "stele.config.ts");
  await writeFile(
    file,
    'import legacy from "./stele-orm.config"; export default {orm:{...legacy,directory:"unified"}}',
  );
  expect(run("migration:generate init")).toContain("unified");
  run("migration:up");
  expect(run("migration:generate old --config stele-orm.config.ts")).toContain(
    "migrations",
  );
  await writeFile(file, "export default {orm:null}");
  expect(run("migration:generate invalid", false)).toContain("stele.config.ts");
  await writeFile(file, "export default {architecture:'base'}");
  expect(run("migration:generate legacy")).toContain("No changes");
});
