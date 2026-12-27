import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { validSampleUrl } from "./config";
import { sqlReferences } from "./migration-inspect";
import { SampleError, type SampleTable } from "./migration-sample-data";
import type { Row, SimulationTarget } from "./migration-simulate";
import { queryFor, quote, type Query } from "./migration-sql";
import type { Dialect } from "./migrations";
import type { Project } from "./project";

type Engine = SimulationTarget["engine"];
type Document = Record<string, unknown>;
export type Reader = (
  name: string,
  table: SampleTable,
  limit: number,
  ids?: Row[string][],
) => Promise<Document[]>;

function sqliteFile(url: string) {
  return url.slice("sqlite://".length).split("?")[0]!;
}

function sameDatabase(engine: Engine, url: string, app: string) {
  if (engine === "sqlite") {
    if (!app.startsWith("sqlite://")) return false;
    const source = statSync(sqliteFile(url));
    const application = statSync(sqliteFile(app), { throwIfNoEntry: false });
    return (
      application &&
      source.dev === application.dev &&
      source.ino === application.ino
    );
  }
  if (!validSampleUrl(engine, app)) return false;
  function identity(value: string) {
    const parsed = new URL(value);
    const host = parsed.hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^(?:127\.0\.0\.1|\[::1\])$/, "localhost");
    const port =
      parsed.port ||
      (engine === "postgres" ? "5432" : engine === "mysql" ? "3306" : "27017");
    return host + ":" + port + "/" + decodeURIComponent(parsed.pathname);
  }
  return identity(url) === identity(app);
}

function sourceUrl(project: Project, engine: Engine, application: boolean) {
  const variable = "STELE_SAMPLE_" + engine.toUpperCase() + "_URL";
  const app =
    engine === "mongodb"
      ? process.env.MONGODB_URL
      : (process.env.DATABASE_URL ?? "sqlite://./app.sqlite");
  const url = application
    ? app
    : (project.settings.simulation.sampling?.sources?.[engine] ??
      process.env[variable]);
  if (!url || !validSampleUrl(engine, url))
    throw new SampleError(
      application
        ? "Sampling requires a matching application URL for " + engine + "."
        : "Sampling requires " +
            variable +
            " or simulation.sampling.sources." +
            engine +
            ".",
    );
  if (!application && app && sameDatabase(engine, url, app))
    throw new SampleError(
      "Sampling requires a separate source. Use --sample-from-app for the application database.",
    );
  return url;
}

function sqlReader(query: Query, engine: Dialect): Reader {
  return (name, table, limit, ids) => {
    const column = (key: string) => "s." + quote(engine, key);
    const fields = [...table.fields.keys()].map(column).join(",");
    const filter = ids
      ? " WHERE " +
        column(table.key) +
        " IN (" +
        ids.map(() => "?").join(",") +
        ")"
      : "";
    return query<Document>(
      "SELECT " +
        fields +
        " FROM " +
        quote(engine, name) +
        " AS s" +
        filter +
        " LIMIT " +
        limit,
      ...(ids ?? []),
    );
  };
}

interface MongoSource {
  collection(name: string): {
    find(filter: object, options: object): { toArray(): Promise<Document[]> };
  };
}

export async function readSource<T>(
  project: Project,
  engine: Engine,
  application: boolean,
  work: (read: Reader, references: Map<string, string>) => Promise<T>,
) {
  const url = sourceUrl(project, engine, application);
  if (engine === "mongodb") {
    const { MongoAdapter } = createRequire(project.path("package.json"))(
      "stele-mongodb",
    );
    const client = MongoAdapter.connect(url);
    try {
      const db: MongoSource = client.db();
      return await work(
        (name, table, limit, ids) => {
          const projection = Object.fromEntries(
            [...table.fields.keys()].map((key) => [key, 1]),
          );
          return db
            .collection(name)
            .find(ids ? { _id: { $in: ids } } : {}, {
              projection,
              limit,
              maxTimeMS: 15000,
            })
            .toArray();
        },
        new Map(
          Object.entries(
            project.settings.simulation.sampling?.references ?? {},
          ),
        ),
      );
    } finally {
      await client.close();
    }
  }
  async function sql(query: Query, dialect: Dialect) {
    return work(sqlReader(query, dialect), await sqlReferences(query, dialect));
  }
  if (engine === "sqlite") {
    const db = new Database(sqliteFile(url), { readonly: true });
    try {
      db.run("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN");
      return await sql(queryFor(db, engine), engine);
    } finally {
      db.close();
    }
  }
  const db = new SQL(url, { max: 1, connectionTimeout: 8 });
  try {
    const session = await db.reserve();
    try {
      const query = queryFor(session, engine);
      await query(
        engine === "postgres"
          ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
          : "START TRANSACTION READ ONLY",
      );
      try {
        return await sql(query, engine);
      } finally {
        await query("ROLLBACK");
      }
    } finally {
      session.release();
    }
  } finally {
    await db.close();
  }
}
