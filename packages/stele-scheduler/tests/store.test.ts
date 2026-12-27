import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  ScheduleBusy,
  withScheduleStore,
  type ScheduleCheckpoint,
} from "../src/store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "stele-schedule-"));
  roots.push(root);
  const project = { path: (file: string) => join(root, file) };
  const path = join(root, ".stele/scheduler/cleanup.sqlite");
  return { project, root, path };
}

const checkpoint: ScheduleCheckpoint = {
  scheduledAt: 1_798_765_432_100,
  completedAt: 1_798_765_432_456,
  status: "completed",
  trash: 3,
  purge: 1,
};

function childCode(operation: string) {
  const store = resolve(import.meta.dirname, "../src/store.ts");
  return `
    import { resolve } from "node:path";
    import { withScheduleStore, ScheduleBusy } from ${JSON.stringify(store)};
    const project = { path: (file) => resolve(file) };
    try {
      await withScheduleStore(project, false, async store => { ${operation} });
    } catch (error) {
      if (!(error instanceof ScheduleBusy)) throw error;
      process.stdout.write("busy");
    }`;
}

function child(root: string, operation: string) {
  return spawnSync("bun", ["-e", childCode(operation)], {
    cwd: root,
    encoding: "utf8",
    timeout: 3000,
  });
}

it("reads absent state without creating a directory and rejects read-only writes", async () => {
  const { project, root } = fixture();
  await withScheduleStore(project, true, async (store) => {
    expect(store.read("database")).toBeUndefined();
    expect(() => store.save("database", checkpoint)).toThrow("read-only");
  });
  expect(existsSync(join(root, ".stele"))).toBe(false);
});

it("opens a checkpoint written by the original core without rebuilding it", async () => {
  const { project, path } = fixture();
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  // Use the historical DDL independently of the current writer.
  db.run(`PRAGMA application_id=0x53544c45;
CREATE TABLE stele_cleanup (
  key TEXT PRIMARY KEY,
  scheduledAt INTEGER NOT NULL,
  completedAt INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'unchanged')),
  trash INTEGER NOT NULL,
  purge INTEGER NOT NULL
) WITHOUT ROWID`);
  db.run(
    "INSERT INTO stele_cleanup VALUES ('original', 100, 201, 'completed', 3, 5)",
  );
  db.close();
  const before = readFileSync(path);
  await withScheduleStore(project, true, async (store) => {
    expect(store.read("original")).toEqual({
      scheduledAt: 100,
      completedAt: 201,
      status: "completed",
      trash: 3,
      purge: 5,
    });
  });
  expect(readFileSync(path)).toEqual(before);
  await withScheduleStore(project, false, async (store) =>
    store.save("original", checkpoint),
  );
  const reader = new Database(path, { readonly: true });
  expect(
    reader
      .query("SELECT completedAt FROM stele_cleanup WHERE key='original'")
      .get(),
  ).toEqual({ completedAt: checkpoint.completedAt });
  reader.close();
});

it("refuses a linked schedule directory when using a plain project resolver", async () => {
  const { project, root } = fixture();
  const outside = fixture().root;
  mkdirSync(join(root, ".stele"));
  symlinkSync(outside, join(root, ".stele", "scheduler"), "dir");
  await expect(
    withScheduleStore(project, false, async () => {}),
  ).rejects.toThrow("Unsafe project path");
  expect(readdirSync(outside)).toEqual([]);
});

it("round-trips checkpoints across reopen, isolates keys and rolls back an async failure", async () => {
  const { project, path } = fixture();
  const key = "orm/'postgres";
  const fail = async () =>
    withScheduleStore(project, false, async (store) => {
      store.save(key, { ...checkpoint, trash: 8 });
      await Promise.resolve();
      throw new Error("cancelled");
    });
  await expect(fail()).rejects.toThrow("cancelled");
  await withScheduleStore(project, false, async (store) => {
    expect(store.read(key)).toBeUndefined();
    store.save(key, checkpoint);
    store.save("mongodb", {
      ...checkpoint,
      status: "unchanged",
      trash: 0,
      purge: 0,
    });
    expect(store.read(key)).toEqual(checkpoint);
  });
  await expect(fail()).rejects.toThrow("cancelled");
  const before = readFileSync(path);
  const status = await withScheduleStore(project, true, async (store) => {
    expect(store.read(key)).toEqual(checkpoint);
    expect(() => store.save(key, checkpoint)).toThrow("read-only");
    return store.read("mongodb")?.status;
  });
  expect(status).toBe("unchanged");
  expect(readFileSync(path)).toEqual(before);
});

it("rejects competing writers in this process and another process until commit", async () => {
  const { root, project } = fixture();
  await withScheduleStore(project, false, async (store) => {
    store.save("sqlite", checkpoint);
    await expect(
      withScheduleStore(project, false, async () => {}),
    ).rejects.toBeInstanceOf(ScheduleBusy);
    const attempt = child(root, 'throw new Error("entered locked project");');
    expect(attempt.status, attempt.stderr).toBe(0);
    expect(attempt.stdout).toBe("busy");
    await withScheduleStore(project, true, async (reader) => {
      expect(reader.read("sqlite")).toBeUndefined();
    });
  });
  const retry = child(
    root,
    'process.stdout.write(store.read("sqlite").status);',
  );
  expect(retry.status, retry.stderr).toBe(0);
  expect(retry.stdout).toBe("completed");
});

it("rejects failed or malformed checkpoints without consuming a scheduled run", async () => {
  const { project } = fixture();
  await withScheduleStore(project, false, async (store) => {
    for (const change of [
      { status: "failed" },
      { completedAt: checkpoint.scheduledAt - 1 },
      { completedAt: Number.MAX_SAFE_INTEGER },
      { trash: 2.5 },
      { purge: -1 },
    ]) {
      expect(() =>
        store.save("job", { ...checkpoint, ...change } as ScheduleCheckpoint),
      ).toThrow("Invalid cleanup schedule checkpoint");
    }
    expect(store.read("job")).toBeUndefined();
  });
});

it("publishes a complete store once when several processes initialize it concurrently", async () => {
  const { root, path, project } = fixture();
  const code = childCode(`
    if (!store.read("job")) {
      store.save("job", ${JSON.stringify(checkpoint)});
      process.stdout.write("created");
    } else process.stdout.write("seen");
  `);
  const attempts = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const proc = Bun.spawn(["bun", "-e", code], {
        cwd: root,
        stderr: "pipe",
      });
      const [exit, out, err] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      expect(exit, err).toBe(0);
      return out;
    }),
  );
  expect(attempts.filter((result) => result === "created")).toHaveLength(1);
  expect(
    attempts.every((result) => ["created", "seen", "busy"].includes(result)),
  ).toBe(true);
  expect(readdirSync(dirname(path))).toEqual(["cleanup.sqlite"]);
  await withScheduleStore(project, true, async (store) => {
    expect(store.read("job")).toEqual(checkpoint);
  });
});

it("revalidates the database if opened between publication and unlinking the temporary name", async () => {
  const { project, path } = fixture();
  await withScheduleStore(project, false, async (store) =>
    store.save("job", checkpoint),
  );
  const temporary = path + ".tmp";
  linkSync(path, temporary);
  const status = withScheduleStore(project, true, async (store) =>
    store.read("job"),
  );
  unlinkSync(temporary);
  await expect(status).resolves.toEqual(checkpoint);
});

it("lets a short concurrent reader finish before committing the checkpoint", async () => {
  const { path, project } = fixture();
  await withScheduleStore(project, false, async (store) => {
    store.save("job", checkpoint);
    const code = `
      import { Database } from "bun:sqlite";
      const db = new Database(${JSON.stringify(path)}, { readonly: true });
      db.run("BEGIN");
      db.query("SELECT * FROM stele_cleanup").all();
      process.stdout.write("ready");
      await Bun.sleep(100);
      db.close();
    `;
    const proc = Bun.spawn(["bun", "-e", code]);
    const first = await proc.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toBe("ready");
  });
  await withScheduleStore(project, true, async (store) => {
    expect(store.read("job")).toEqual(checkpoint);
  });
});

it("recovers without a stale lock or a partial checkpoint after abrupt process exit", async () => {
  const { root, project } = fixture();
  const interrupted = child(
    root,
    `store.save("job", ${JSON.stringify(checkpoint)}); process.exit(41);`,
  );
  expect(interrupted.status, interrupted.stderr).toBe(41);
  await withScheduleStore(project, false, async (store) => {
    expect(store.read("job")).toBeUndefined();
    store.save("job", checkpoint);
  });
  await withScheduleStore(project, true, async (store) => {
    expect(store.read("job")).toEqual(checkpoint);
  });
});

it("rejects a foreign database without altering it", async () => {
  const { path, project } = fixture();
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.run("CREATE TABLE business (id INTEGER PRIMARY KEY)");
  db.close();
  const before = readFileSync(path);
  for (const readonly of [true, false])
    await expect(
      withScheduleStore(project, readonly, async () => {}),
    ).rejects.toThrow("Not a Stele");
  expect(readFileSync(path)).toEqual(before);
});

it("never takes ownership of an empty existing file or orphaned journal", async () => {
  const { path, project } = fixture();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + "-journal", "unrelated");
  await expect(
    withScheduleStore(project, false, async () => {}),
  ).rejects.toThrow("sidecar");
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(path + "-journal", "utf8")).toBe("unrelated");
  rmSync(path + "-journal");
  writeFileSync(path, "");
  await expect(
    withScheduleStore(project, false, async () => {}),
  ).rejects.toThrow("Not a Stele");
  expect(readFileSync(path).length).toBe(0);
});

it.each(["", "-journal", "-wal", "-shm"])(
  "rejects symbolic and hard links for cleanup.sqlite%s",
  async (suffix) => {
    for (const link of [symlinkSync, linkSync]) {
      const { path, project, root } = fixture();
      mkdirSync(dirname(path), { recursive: true });
      if (suffix) await withScheduleStore(project, false, async () => {});
      const target = join(root, "unrelated");
      writeFileSync(target, "untouched");
      link(target, path + suffix);
      for (const readonly of [true, false])
        await expect(
          withScheduleStore(project, readonly, async () => {}),
        ).rejects.toThrow("Unsafe project path");
      expect(readFileSync(target, "utf8")).toBe("untouched");
    }
  },
);
