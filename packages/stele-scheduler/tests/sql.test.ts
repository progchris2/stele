import { beforeEach, expect, it, vi } from "vitest";
import { withSqlSchedule } from "../src/sql";
import { ScheduleBusy } from "../src/store";

// Exercise admission and loss of ownership deterministically. Integration
// tests against the actual servers cover SQL syntax and durable checkpoints.
const session = vi.hoisted(() => {
  const query = vi.fn<(sql: string) => object[]>();
  const committed = vi.fn();
  const open = vi.fn();
  const released = vi.fn();
  const closed = vi.fn();
  const connection = Object.assign(
    async (parts: TemplateStringsArray) => query(parts.join("?")),
    {
      async begin(run: (tx: unknown) => Promise<unknown>) {
        const result = await run(connection);
        committed();
        return result;
      },
      reserve: async () => connection,
      release: released,
      close: closed,
    },
  );
  return { connection, query, committed, released, closed, open };
});

vi.mock("bun", () => ({
  SQL: class {
    constructor(url: string, options: object) {
      session.open(url, options);
      return session.connection;
    }
  },
}));

const namespace = "f".repeat(64);
const scope = "a".repeat(64);
const checkpoint = {
  scheduledAt: 100,
  completedAt: 200,
  status: "unchanged",
  trash: 0,
  purge: 0,
} as const;
const engines = ["postgres", "mysql"] as const;

beforeEach(() => {
  vi.clearAllMocks();
  session.query.mockReset();
});

it.each(engines)(
  "reads an absent %s table without creating or locking it",
  async (backend) => {
    session.query.mockImplementation((sql) => {
      if (sql.includes("AS marker")) return [];
      if (sql.includes("AS ms")) return [{ ms: "1798765432100" }];
      throw new Error("Unexpected query");
    });
    await withSqlSchedule(
      backend,
      backend + "://localhost/db",
      namespace,
      true,
      async (store) => {
        expect(await store.now()).toBe(1798765432100);
        expect(await store.read(scope)).toBeUndefined();
        await expect(store.save(scope, checkpoint)).rejects.toThrow(
          "read-only",
        );
      },
    );
    expect(session.closed).toHaveBeenCalledOnce();
    expect(session.open).toHaveBeenCalledWith(backend + "://localhost/db", {
      database: "db",
      port: backend === "postgres" ? 5432 : 3306,
    });
  },
);

it.each(engines)(
  "reports %s contention before entering the callback",
  async (backend) => {
    const run = vi.fn();
    session.query.mockReturnValue([
      { acquired: backend === "postgres" ? false : 0 },
    ]);
    await expect(
      withSqlSchedule(
        backend,
        backend + "://localhost/db",
        namespace,
        false,
        run,
      ),
    ).rejects.toBeInstanceOf(ScheduleBusy);
    expect(run).not.toHaveBeenCalled();
    expect(session.query).toHaveBeenCalledOnce();
    expect(session.closed).toHaveBeenCalledOnce();
  },
);

it("does not mistake a failed GET_LOCK for contention", async () => {
  session.query.mockReturnValue([{ acquired: null }]);
  await expect(
    withSqlSchedule("mysql", "mysql://localhost/db", namespace, false, vi.fn()),
  ).rejects.toThrow("Cannot acquire");
  expect(session.released).toHaveBeenCalledOnce();
});

it.each(engines)(
  "never overwrites a malformed %s checkpoint",
  async (backend) => {
    session.query.mockImplementation((sql) => {
      if (sql.includes("AS acquired")) return [{ acquired: true, owner: "1" }];
      if (sql.includes("AS marker"))
        return [{ marker: "stele:cleanup-schedule:v1" }];
      if (sql.includes("AS owner")) return [{ owner: "1" }];
      if (sql.includes("AS held")) return [{ held: 1 }];
      if (sql.includes("SELECT checkpoint"))
        return [{ checkpoint: JSON.stringify({ ...checkpoint, trash: -1 }) }];
      if (sql.includes("RELEASE_LOCK")) return [];
      throw new Error("Unexpected query");
    });
    await expect(
      withSqlSchedule(
        backend,
        backend + "://localhost/db",
        namespace,
        false,
        (store) => store.save(scope, checkpoint),
      ),
    ).rejects.toThrow("Invalid cleanup schedule checkpoint");
    expect(session.committed).not.toHaveBeenCalled();
  },
);

it.each(engines)(
  "rejects an unrelated %s table before running maintenance",
  async (backend) => {
    const run = vi.fn();
    session.query.mockImplementation((sql) => {
      if (sql.includes("AS acquired")) return [{ acquired: true, owner: "1" }];
      if (sql.includes("AS marker")) return [{ marker: null }];
      if (sql.includes("RELEASE_LOCK")) return [];
      throw new Error("Unexpected query");
    });
    await expect(
      withSqlSchedule(
        backend,
        backend + "://localhost/db",
        namespace,
        false,
        run,
      ),
    ).rejects.toThrow("Not a Stele");
    expect(run).not.toHaveBeenCalled();
    expect(session.committed).not.toHaveBeenCalled();
  },
);

it.each(engines)(
  "aborts %s publication on ownership loss without retrying the callback",
  async (backend) => {
    let lost = false;
    session.query.mockImplementation((sql) => {
      if (sql.includes("AS acquired")) return [{ acquired: true, owner: "1" }];
      if (sql.includes("AS marker"))
        return [{ marker: "stele:cleanup-schedule:v1" }];
      if (sql.includes("AS owner")) return [{ owner: lost ? "2" : "1" }];
      if (sql.includes("AS held")) return [{ held: lost ? null : 1 }];
      if (sql.includes("RELEASE_LOCK")) return [];
      throw new Error("Unexpected query");
    });
    const run = vi.fn(async () => {
      lost = true;
    });
    await expect(
      withSqlSchedule(
        backend,
        backend + "://localhost/db",
        namespace,
        false,
        run,
      ),
    ).rejects.toThrow("Lost cleanup");
    expect(run).toHaveBeenCalledOnce();
    expect(session.committed).not.toHaveBeenCalled();
    if (backend === "mysql") {
      expect(session.query).toHaveBeenLastCalledWith(
        expect.stringContaining("RELEASE_LOCK"),
      );
      expect(session.released).toHaveBeenCalledOnce();
    }
    expect(session.closed).toHaveBeenCalledOnce();
  },
);
