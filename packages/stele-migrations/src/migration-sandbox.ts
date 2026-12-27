import { SQL } from "bun";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "./project";
import type { SimulationTrace } from "./migration-report-data";

type Engine = "postgres" | "mysql" | "mongodb";
// Same immutable images as the persistence integration tests. No host paths
// are mounted and the random published port only listens on loopback.
const images = {
  postgres:
    "postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67",
  mysql:
    "mysql@sha256:563602a18ffd5be220968e8508d84c9dcd80fbffe69e28af51572db29e3285b2",
  mongodb:
    "mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c",
};
const ports = { postgres: 5432, mysql: 3306, mongodb: 27017 };
export async function cleanup(
  description: string,
  remove: () => unknown,
  trace?: SimulationTrace,
  resource = "database",
) {
  try {
    if (trace) await trace.measure(resource, remove, true);
    else await remove();
  } catch {
    throw new Error("Unable to remove " + description);
  }
}

function docker(args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: args[0] === "run" ? 180000 : 15000,
  });
  if (result.status !== 0)
    throw new Error(
      "Docker " +
        args[0] +
        " failed. Check Docker or configure a dedicated simulation server.",
    );
  return result.stdout.trim();
}

async function withContainer(
  engine: Engine,
  signal: AbortSignal,
  run: (url: string) => Promise<string>,
  trace?: SimulationTrace,
) {
  const password = crypto.randomUUID();
  const env: NodeJS.ProcessEnv =
    engine === "postgres"
      ? { POSTGRES_PASSWORD: password }
      : engine === "mysql"
        ? { MYSQL_ROOT_PASSWORD: password, MYSQL_ROOT_HOST: "%" }
        : {
            MONGO_INITDB_ROOT_USERNAME: "stele",
            MONGO_INITDB_ROOT_PASSWORD: password,
          };
  const port = ports[engine];
  const id = docker(
    [
      "run",
      "--rm",
      "-d",
      "-p",
      "127.0.0.1::" + port,
      ...Object.keys(env).flatMap((key) => ["-e", key]),
      images[engine],
    ],
    env,
  );
  if (!/^[a-f0-9]{64}$/.test(id))
    throw new Error("Unexpected simulation container identifier");
  try {
    const host = docker(["port", id, port + "/tcp"]);
    if (!/^127\.0\.0\.1:\d+$/.test(host))
      throw new Error("Unexpected simulation container address");
    const check = {
      postgres: ["pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      mysql: [
        "sh",
        "-c",
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h127.0.0.1 -uroot -e "SELECT 1"',
      ],
      mongodb: [
        "sh",
        "-c",
        'mongosh --quiet --host 127.0.0.1 -u stele -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "db.adminCommand({ping:1})"',
      ],
    }[engine];
    for (let i = 0; i < 90; i++) {
      signal.throwIfAborted();
      const ready = spawnSync("docker", ["exec", id, ...check], {
        stdio: "ignore",
        timeout: 4000,
      });
      if (ready.status === 0) {
        const url = {
          postgres:
            "postgres://postgres:" + password + "@" + host + "/postgres",
          mysql:
            "mysql://root:" + password + "@" + host + "/mysql?sslmode=require",
          mongodb:
            "mongodb://stele:" +
            password +
            "@" +
            host +
            "/admin?authSource=admin&directConnection=true&serverSelectionTimeoutMS=5000",
        }[engine];
        return await run(url);
      }
      await Bun.sleep(500);
    }
    throw new Error(
      "Timed out waiting for the temporary " + engine + " server",
    );
  } finally {
    await cleanup(
      "simulation container " + id,
      () => docker(["rm", "-f", "-v", id]),
      trace,
      "container",
    );
  }
}

export async function withSandbox(
  project: Project,
  engine: Engine | "sqlite",
  signal: AbortSignal,
  work: (url: string, name: string) => Promise<string>,
  trace?: SimulationTrace,
) {
  const name = "stele_sim_" + crypto.randomUUID().replaceAll("-", "");
  if (engine === "sqlite") {
    const dir = await mkdtemp(join(tmpdir(), "stele-simulation-"));
    try {
      return await work("sqlite://" + join(dir, "test.sqlite"), name);
    } finally {
      await cleanup(
        "temporary SQLite directory",
        () => rm(dir, { recursive: true, force: true }),
        trace,
        "SQLite directory",
      );
    }
  }
  async function server(connection: string) {
    const address = URL.parse(connection);
    const schemes = {
      postgres: ["postgres:", "postgresql:"],
      mysql: ["mysql:"],
      mongodb: ["mongodb:", "mongodb+srv:"],
    };
    if (
      !address?.hostname ||
      !schemes[engine as Engine].includes(address.protocol) ||
      connection === process.env.DATABASE_URL ||
      connection === process.env.MONGODB_URL
    )
      throw new Error("Use a separate " + engine + " simulation server URL");
    signal.throwIfAborted();
    if (
      engine === "mongodb" &&
      address.username &&
      !address.searchParams.has("authSource") &&
      address.pathname.length > 1
    )
      address.searchParams.set(
        "authSource",
        decodeURIComponent(address.pathname.slice(1)),
      );
    address.pathname = "/" + name;
    // The Mongo client claims a fresh namespace and drops it before closing.
    if (engine === "mongodb") return work(address.href, name);
    const admin = new SQL(connection, { max: 1, connectionTimeout: 8 });
    try {
      try {
        await admin.unsafe("CREATE DATABASE " + name);
      } catch {
        throw new Error(
          "Cannot create a temporary " +
            engine +
            " database. Check simulation server access and privileges.",
        );
      }
      try {
        return await work(address.href, name);
      } finally {
        await cleanup(
          "temporary " + engine + " database " + name,
          () => admin.unsafe("DROP DATABASE " + name),
          trace,
          "database",
        );
      }
    } finally {
      await admin.close();
    }
  }
  const override =
    project.settings.simulation.servers?.[engine] ??
    process.env["STELE_SIMULATION_" + engine.toUpperCase() + "_URL"];
  return override === undefined
    ? withContainer(engine, signal, server, trace)
    : server(override);
}
