import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import {
  type Entry,
  evaluate,
  type Observation,
  type RecordRow,
  type Server,
} from "./matrix";

const python = ".venv/bin/python";
// Resolve Node before `bun --bun` puts its own node shim on Vitest's PATH.
const node = process.env.STELE_GRPC_NODE ?? "node";

export function fixtures(target: "lab" | "stele" = "lab") {
  const nodeVersion = execFileSync(
    node,
    ["-p", "process.versions.bun ? '' : process.versions.node"],
    { encoding: "utf8", timeout: 5000 },
  ).trim();
  if (!nodeVersion) throw new Error("The control peer requires real Node.js");
  const directory = mkdtempSync(join(tmpdir(), "stele-grpc-"));
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, {
      cwd: directory,
      stdio: "ignore",
      timeout: 10000,
    });
  try {
    writeFileSync(
      join(directory, "ca.cnf"),
      "[req]\ndistinguished_name=subject\nx509_extensions=ca\n[subject]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n",
    );
    for (const name of ["ca", "unknown"]) {
      openssl(
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=Lab ${name}`,
        "-keyout",
        `${name}.key`,
        "-out",
        `${name}.pem`,
        "-config",
        "ca.cnf",
      );
    }
    openssl(
      "req",
      "-new",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "key.pem",
      "-out",
      "server.csr",
    );
    for (const name of ["server", "wrong"]) {
      const san =
        name === "server"
          ? "DNS:localhost,IP:127.0.0.1"
          : "DNS:invalid.example";
      writeFileSync(
        join(directory, "extensions"),
        `basicConstraints=CA:FALSE\nsubjectAltName=${san}\nextendedKeyUsage=serverAuth\n`,
      );
      openssl(
        "x509",
        "-req",
        "-in",
        "server.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "extensions",
        "-out",
        `${name}.pem`,
      );
    }
    const version = (pkg: string): string =>
      JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, "utf8"))
        .version;
    const versions = {
      bun: Bun.version,
      node: nodeVersion,
      ...JSON.parse(
        execFileSync(
          python,
          [
            "-c",
            "import sys, grpc, json, google.protobuf as pb; print(json.dumps(dict(python=sys.version.split()[0],grpcio=grpc.__version__,protobuf=pb.__version__)))",
          ],
          { encoding: "utf8", timeout: 5000 },
        ),
      ),
      "grpc-js": version("@grpc/grpc-js"),
      "connect-node": version("@connectrpc/connect-node"),
      "ts-proto": version("ts-proto"),
      "protobuf-es": version("@bufbuild/protobuf"),
    };
    if (target === "stele")
      execFileSync(
        process.execPath,
        [
          "../../packages/stele-grpc/scripts/install-peer.ts",
          join(directory, "consumer"),
        ],
        { timeout: 120000 },
      );
    return { directory, dispose, versions };
  } catch (error) {
    dispose();
    throw error;
  }
}

// The server stays reachable after the first connection is severed. A replay
// would therefore reach the same mutation counter.
async function relay(port: number) {
  const connections = new Set<Socket>();
  const server = createServer((socket) => {
    const upstream = createConnection(port, "127.0.0.1");
    for (const [a, b] of [
      [socket, upstream],
      [upstream, socket],
    ]) {
      connections.add(a);
      a.on("error", () => a.destroy());
      a.once("close", () => {
        connections.delete(a);
        b.destroy();
      });
      a.pipe(b);
    }
  });
  const cut = () => {
    for (const socket of connections) socket.destroy();
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("relay startup failed");
  return {
    port: address.port,
    cut,
    close: async () => {
      cut();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function peer(
  entry: Entry,
  directory: string,
  role: "client" | "server",
  port?: number,
) {
  const consumer = join(directory, "consumer");
  const installed = entry.direction === role && entry.engine === "stele";
  const args =
    entry.direction !== role
      ? [python, "-B", "python/matrix.py"]
      : installed
        ? [
            process.execPath,
            "--no-install",
            "packages/stele-grpc/scripts/interop.ts",
          ]
        : [
            entry.runtime === "node" ? node : "bun",
            `candidates/${entry.engine}.ts`,
          ];
  const child = spawn(
    [...args, role, entry.scenario, directory, ...(port ? [String(port)] : [])],
    {
      ...(installed && { cwd: consumer }),
      env: {
        ...process.env,
        PYTHONPATH: "gen/python",
        STELE_GRPC_TARGET: entry.engine,
      },
      stdout: "pipe",
      stderr: "ignore",
      timeout: role === "client" ? 10000 : 18000,
      killSignal: "SIGKILL",
    },
  );
  async function* lines() {
    let buffer = "";
    for await (const chunk of child.stdout) {
      buffer += new TextDecoder().decode(chunk);
      if (buffer.length > 1024) throw new Error("excess peer output");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      yield* lines;
    }
    if (buffer || (await child.exited) !== 0) {
      throw new Error(
        `${role} failed (exit ${child.exitCode}, signal ${child.signalCode})`,
      );
    }
  }
  const output = lines();
  return {
    next: async () => (await output.next()).value,
    finish: async () => {
      if (!(await output.next()).done) throw new Error(`extra ${role} output`);
    },
    stop: () => child.kill("SIGTERM"),
    cleanup: async () => {
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
    },
  };
}

function parse<T>(line: unknown) {
  try {
    if (typeof line === "string") return JSON.parse(line) as T;
  } catch {}
  throw new Error("invalid peer output");
}

async function reuse(port: number) {
  const check = createServer();
  await new Promise<void>((resolve, reject) => {
    check.once("error", reject);
    check.listen(port, "127.0.0.1", () =>
      check.close((error) => (error ? reject(error) : resolve())),
    );
  });
}

export async function exercise(
  entry: Entry,
  { directory, versions }: ReturnType<typeof fixtures>,
): Promise<RecordRow> {
  const start = performance.now();
  const server = peer(entry, directory, "server");
  let client: ReturnType<typeof peer> | undefined;
  let proxy: Awaited<ReturnType<typeof relay>> | undefined;
  try {
    const port = Number(await server.next());
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error("missing listening port");
    if (entry.scenario === "loss") proxy = await relay(port);
    client = peer(entry, directory, "client", proxy?.port ?? port);
    if (proxy) {
      if ((await server.next()) !== "cut")
        throw new Error("missing mutation signal");
      proxy.cut();
    }
    const observation = parse<Observation>(await client.next());
    await client.finish();
    server.stop();
    const served = parse<Server>(await server.next());
    await server.finish();
    await reuse(port);
    const result = evaluate(
      entry.scenario,
      observation,
      served,
      entry.engine,
      entry.direction,
    );
    const {
      messages,
      initial,
      trailers,
      valid,
      status,
      tlsFailure,
      acknowledged,
      tenantDenied,
      indeterminate,
    } = observation;
    const { calls, mutations, cancelled, decoded, authHeaders } = served;
    if (!Number.isSafeInteger(decoded) || (decoded ?? -1) < 0)
      throw new Error("malformed codec evidence");
    return {
      ...entry,
      versions,
      os: process.platform,
      status,
      result,
      ms: Math.round(performance.now() - start),
      evidence: {
        client: {
          messages,
          initial,
          trailers,
          valid,
          status,
          tlsFailure,
          acknowledged,
          tenantDenied,
          indeterminate,
        },
        server: {
          calls,
          mutations,
          cancelled,
          decoded,
          authHeaders,
          valid: served.valid,
          restarted: served.restarted,
        },
      },
    };
  } finally {
    await Promise.all([client?.cleanup(), server.cleanup(), proxy?.close()]);
  }
}
