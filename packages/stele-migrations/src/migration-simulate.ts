import { isDeepStrictEqual } from "node:util";
import type { Migration } from "./migration-catalog";
import type { Dialect } from "./migrations";
import type { Project } from "./project";
import { withSandbox } from "./migration-sandbox";
import { scripts, withSimulatedSql } from "./migration-simulate-sql";
import { withSimulatedMongo } from "./migration-simulate-mongo";
import { prepareSample, type SampleOptions } from "./migration-sample";
import { SampleError } from "./migration-sample-data";
import type { SimulationTrace } from "./migration-report-data";

type OrmTarget = {
  engine: Dialect;
  dir: string;
  versions: string[];
  reviewed?: { up: string; down: string };
};
export type SqlTarget = OrmTarget | { engine: Dialect; items: Migration[] };
export type SimulationTarget =
  OrmTarget | { engine: Dialect | "mongodb"; items: Migration[] };
function isSql(target: SimulationTarget): target is SqlTarget {
  return target.engine !== "mongodb";
}
export type Row = Record<string, string | number | boolean | null>;
export type Fixtures = (
  table: string,
  generate: (index: number) => Row,
) => Row[];
export interface SimulationSession {
  replay(): Promise<void>;
  seed(
    fixtures: Fixtures,
    insertedRow?: (table: string) => void,
  ): Promise<number>;
  migrate(direction: "up" | "down"): Promise<void>;
  inspect(state: "before" | "after"): Promise<unknown>;
}

function loadFixtures(project: Project, driver: string): Fixtures {
  const path = project.settings.simulation.fixtures;
  const data: Record<string, Row[]> = path
    ? JSON.parse(project.read(path) ?? "null")
    : {};
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Expected a simulation fixture object");
  for (const [key, rows] of Object.entries(data)) {
    if (
      !/^(?:(?:orm|database|mongodb)\.)?[A-Za-z_]\w*$/.test(key) ||
      !Array.isArray(rows) ||
      rows.some(
        (row) =>
          !row ||
          Array.isArray(row) ||
          typeof row !== "object" ||
          !Object.keys(row).length ||
          Object.values(row).some(
            (value) =>
              value !== null &&
              !["number", "boolean", "string"].includes(typeof value),
          ),
      )
    )
      throw new Error("Invalid simulation fixtures for " + key);
  }
  return (table, generate) => {
    const key = driver + "." + table;
    if (Object.hasOwn(data, key)) return data[key]!;
    if (Object.hasOwn(data, table)) return data[table]!;
    return [generate(1), generate(2)];
  };
}

export async function simulateMigration(
  project: Project,
  target: SimulationTarget,
  sample?: SampleOptions,
  trace?: SimulationTrace,
) {
  const engine = target.engine;
  const label =
    "items" in target ? target.items.at(-1)!.label : target.versions.at(-1)!;
  const driver =
    engine === "mongodb" ? "mongodb" : "items" in target ? "database" : "orm";
  const title =
    driver + (engine === driver ? "" : " · " + engine) + " · " + label;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  let stage = "fixtures";
  async function check<T>(
    name: string,
    work: () => T | Promise<T>,
  ): Promise<T> {
    stage = name;
    return trace ? trace.measure(name, work) : work();
  }
  try {
    const fallback = await check("fixtures", () =>
      loadFixtures(project, driver),
    );
    const steps = await check("history validation", () => {
      const history = isSql(target) ? scripts(project, target) : [];
      trace?.schema(target, history);
      return history;
    });
    const data = sample
      ? await check("sampling", () =>
          prepareSample(project, target, steps, sample, abort.signal, trace),
        )
      : undefined;
    const fixtures: Fixtures = (table, generate) => {
      const sampled = data?.rows.get(table);
      if (sampled) return sampled;
      let generated = false;
      const rows = fallback(table, (n) => {
        generated = true;
        return generate(n);
      });
      trace?.recordRows(table, rows, generated ? "generated" : "fixture");
      return rows;
    };
    async function cycle(session: SimulationSession) {
      trace?.endSetup("passed");
      abort.signal.throwIfAborted();
      await check("previous migrations", () => session.replay());
      const before = await check("previous schema", () =>
        session.inspect("before"),
      );
      const count = await check("fixture insertion", () =>
        session.seed(fixtures, trace?.inserted.bind(trace)),
      );
      let after: unknown;
      for (const [i, direction] of (["up", "down", "up"] as const).entries()) {
        abort.signal.throwIfAborted();
        const name = i === 2 ? "second up" : direction;
        await check(name, () => session.migrate(direction));
        await check(name + " schema verification", async () => {
          const schema = await session.inspect(
            direction === "down" ? "before" : "after",
          );
          if (!i) after = schema;
          else if (
            !isDeepStrictEqual(direction === "down" ? before : after, schema)
          )
            throw new Error("Schema mismatch after " + direction);
        });
      }
      stage = "cleanup";
      return (
        "Simulation passed · " +
        title +
        " · " +
        count +
        (count === 1 ? " fixture row" : " fixture rows") +
        (data
          ? " · " +
            data.selected +
            " sampled · " +
            data.related +
            " related · masked"
          : "") +
        " · up → down → up · schemas verified"
      );
    }
    abort.signal.throwIfAborted();
    stage = "temporary database";
    trace?.beginSetup();
    const result = await withSandbox(
      project,
      engine,
      abort.signal,
      async (url, name) => {
        stage = "database connection";
        if (!isSql(target))
          return withSimulatedMongo(
            project,
            url,
            name,
            target.items,
            cycle,
            trace,
          );
        return withSimulatedSql(url, name, target, steps, cycle);
      },
      trace,
    );
    abort.signal.throwIfAborted();
    return result;
  } catch (error) {
    // Engine errors can echo bound values and connection parameters.
    const reason = error instanceof Error ? error.message : "";
    const code = (error as { code?: unknown; errno?: unknown })?.code;
    const diagnostic = /not null|null values|cannot be null/i.test(reason)
      ? "A required column has no value for existing rows."
      : /unique constraint|duplicate key|duplicate entry/i.test(reason)
        ? "A uniqueness constraint was violated."
        : /foreign key/i.test(reason)
          ? "A foreign key constraint was violated."
          : /document failed validation/i.test(reason)
            ? "A document does not match the validator."
            : /lock table can only/i.test(reason)
              ? "Table locks require a transaction."
              : typeof code === "string" && /^[A-Z0-9_]{3,48}$/.test(code)
                ? "Driver error " + code
                : "";
    const detail =
      error instanceof SampleError ||
      /^(?:Docker |Unable to remove |Timed out waiting|Use a separate |Cannot create a temporary |Cannot verify |Schema mismatch|Invalid simulation |Expected a simulation |Missing simulation |Resolve pending |Existing documents |Unknown fixture )/.test(
        reason,
      )
        ? ". " + reason
        : diagnostic
          ? ". " + diagnostic
          : "";
    throw new Error(
      "Simulation failed · " +
        title +
        " · " +
        (abort.signal.aborted ? "cancelled" : stage) +
        detail,
      { cause: error },
    );
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
