import { strict as assert } from "node:assert";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../../", import.meta.url));
export const output = join(root, "dist/pilots");
const core = "stele-core-1.0.0.tgz";
export const image =
  "redis@sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99";
const projects = {
  atelier: ["application", "calendar", "bookings", "test/calendar.test"],
  vigie: ["application", "history", "feed", "test/readings.test"],
};
type Name = keyof typeof projects;
export const names = Object.keys(projects) as Name[];

function command(
  bin: string,
  args: string[],
  cwd = root,
  env: NodeJS.ProcessEnv = process.env,
) {
  const result = spawnSync(bin, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 90000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(args[0] + " failed\n" + result.stderr + result.stdout);
  return result.stdout.trim();
}
export async function digest(file: string) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

export class Distribution {
  constructor(readonly stage: string) {}
  async create() {
    await mkdir(output, { recursive: true });
    command(
      process.execPath,
      [
        "pm",
        "pack",
        "--destination",
        this.stage,
        "--ignore-scripts",
        "--quiet",
      ],
      join(root, "packages/core"),
    );
    const archive = join(this.stage, core);
    const integrity =
      "sha512-" +
      createHash("sha512")
        .update(await readFile(archive))
        .digest("base64");
    const checksum = await digest(archive);
    const checksums = [checksum + "  " + core];
    for (const name of names) {
      const directory = join(root, "pilots", name);
      const lock = (await readFile(join(directory, "bun.lock"), "utf8"))
        .split("\n")
        .find((line) => line.includes('"@stele/core": ['));
      assert.ok(
        lock?.includes(integrity),
        "The built core differs from " +
          name +
          "/bun.lock. Check the Bun version and the reviewed core archive.",
      );
      await mkdir(join(directory, "vendor"), { recursive: true });
      const vendor = join(directory, "vendor", core);
      if (
        !(await Bun.file(vendor).exists()) ||
        (await digest(vendor)) !== checksum
      )
        await copyFile(archive, vendor);
      const files = [
        ".env.example",
        ".gitignore",
        "README.md",
        "package.json",
        "bun.lock",
        "tsconfig.json",
        "inspect.ts",
        "main.ts",
        "vendor/" + core,
        ...projects[name].map(
          (path) => (path.startsWith("test/") ? "" : "src/") + path + ".ts",
        ),
      ];
      const filename = name + "-1.0.0.tgz";
      const payload = join(this.stage, name + ".tar");
      command(
        "tar",
        [
          "--format=ustar",
          "-cf",
          payload,
          ...files.map((file) => name + "/" + file),
        ],
        join(root, "pilots"),
        { ...process.env, COPYFILE_DISABLE: "1" },
      );
      // tar -z can inject the wall clock in the gzip header on macOS.
      await writeFile(
        join(this.stage, filename),
        gzipSync(await readFile(payload)),
      );
      checksums.push(
        (await digest(join(this.stage, filename))) + "  " + filename,
      );
    }
    for (const filename of [core, ...names.map((name) => name + "-1.0.0.tgz")])
      await copyFile(join(this.stage, filename), join(output, filename));
    await writeFile(join(output, "SHA256SUMS"), checksums.join("\n") + "\n");
    return checksums;
  }
  async install(name: Name, redisUrl: string) {
    const file = join(this.stage, name + "-1.0.0.tgz");
    command("tar", ["-xzf", file], this.stage);
    const cwd = join(this.stage, name);
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(name === "vigie" ? { REDIS_URL: redisUrl } : {}),
      NO_COLOR: "1",
    };
    const run = (...args: string[]) =>
      command(process.execPath, args, cwd, env);
    run("install", "--frozen-lockfile", "--ignore-scripts");
    run("audit");
    const installed = join(cwd, "node_modules/@stele/core");
    assert.equal(
      await realpath(installed),
      join(await realpath(cwd), "node_modules/@stele/core"),
    );
    const manifest = await Bun.file(join(installed, "package.json")).json();
    assert.equal(manifest.name, "@stele/core");
    assert.equal(manifest.version, "1.0.0");
    for (const path of command("tar", ["-tzf", join(this.stage, core)]).split(
      "\n",
    )) {
      if (!path.endsWith(".ts")) continue;
      const source = path.replace(/^package\//, "");
      assert.equal(
        await digest(join(installed, source)),
        await digest(join(root, "packages/core", source)),
        source,
      );
    }
    run("run", "typecheck");
    run("run", "test");
    const schema = JSON.parse(run("run", "openapi"));
    const route =
      name === "atelier" ? "/bookings" : "/stations/{station}/readings";
    assert.equal(schema.paths[route].post.requestBody.required, true);
    await writeFile(
      join(output, name + ".openapi.json"),
      JSON.stringify(schema, null, 2) + "\n",
    );
    console.log(
      name +
        ": isolated archive, audit, installed sources, typecheck, tests and OpenAPI passed",
    );
  }
}

export class RedisFixture {
  private id = "";
  private paused = false;
  private readonly owner = randomUUID();
  private action(operation: "pause" | "unpause" | "stop") {
    assert.match(this.id, /^[a-f0-9]{64}$/);
    assert.equal(
      command("docker", [
        "container",
        "inspect",
        "--format",
        '{{index .Config.Labels "stele.pilots.owner"}}',
        this.id,
      ]),
      this.owner,
    );
    command("docker", [
      operation,
      ...(operation === "stop" ? ["--timeout", "3"] : []),
      this.id,
    ]);
  }
  async start() {
    this.id = command("docker", [
      "run",
      "--detach",
      "--rm",
      "--pull=never",
      "--label",
      "stele.pilots.owner=" + this.owner,
      "--tmpfs",
      "/data:rw,noexec,nosuid,size=32m",
      "-p",
      "127.0.0.1::6379",
      image,
      "redis-server",
      "--save",
      "",
      "--appendonly",
      "no",
    ]);
    const endpoint = command("docker", ["port", this.id, "6379/tcp"]);
    assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
    for (let i = 0; i < 30; i++) {
      if (command("docker", ["exec", this.id, "redis-cli", "ping"]) === "PONG")
        return "redis://" + endpoint;
      await Bun.sleep(100);
    }
    throw new Error("Redis did not become ready");
  }
  rangeCalls() {
    const stats = command("docker", [
      "exec",
      this.id,
      "redis-cli",
      "INFO",
      "commandstats",
    ]);
    return Number(stats.match(/cmdstat_xrange:calls=(\d+)/)?.[1] ?? 0);
  }
  pause() {
    this.action("pause");
    this.paused = true;
  }
  resume() {
    if (this.paused) {
      this.action("unpause");
      this.paused = false;
    }
  }
  async stop() {
    if (!this.id) return;
    try {
      this.resume();
    } finally {
      this.action("stop");
    }
    // --rm is asynchronous even after docker stop has returned.
    for (let i = 0; i < 50; i++) {
      if (
        !command("docker", [
          "ps",
          "-aq",
          "--filter",
          "label=stele.pilots.owner=" + this.owner,
        ])
      )
        return;
      await Bun.sleep(100);
    }
    throw new Error("Redis container was not removed: " + this.id);
  }
}

export async function within<T>(work: Promise<T>, ms: number, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " timed out")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class Server {
  private child: ChildProcess | undefined;
  private exited: Promise<number | null> = Promise.resolve(null);
  private url = "";
  constructor(
    private readonly cwd: string,
    private readonly env: Record<string, string>,
  ) {}
  async start() {
    assert.ok(!this.child);
    const child = (this.child = spawn(process.execPath, ["main.ts"], {
      cwd: this.cwd,
      env: {
        PATH: process.env.PATH,
        HOST: "127.0.0.1",
        PORT: "0",
        LOG_LEVEL: "error",
        NODE_ENV: "production",
        ...this.env,
      },
      stdio: ["ignore", "pipe", "inherit"],
    }));
    const ready = Promise.withResolvers<number>();
    child.once("error", ready.reject);
    this.exited = new Promise((resolve) => {
      child.once("exit", (code) => {
        ready.reject(new Error("Boot failed " + this.cwd));
        resolve(code);
      });
    });
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      if (!line.startsWith("{")) return;
      const event = JSON.parse(line);
      if (event.event === "listening") ready.resolve(event.port);
    });
    const port = await within(ready.promise, 6000, "listen");
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    this.url = "http://127.0.0.1:" + port;
    assert.equal((await this.get("/health/ready")).status, 200);
  }
  events(path: string, signal: AbortSignal, lastId?: string) {
    return fetch(this.url + path, {
      signal,
      headers: lastId ? { "Last-Event-ID": lastId } : {},
    });
  }
  get(path: string, headers: Record<string, string> = {}) {
    return fetch(this.url + path, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
  }
  post(path: string, body: object, extra: Record<string, string> = {}) {
    return fetch(this.url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + this.env.API_TOKEN,
        ...extra,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  }
  async stop() {
    if (!this.child) return;
    const child = this.child;
    try {
      assert.equal(child.exitCode, null, "unexpected exit");
      child.kill("SIGTERM");
      assert.equal(await within(this.exited, 5000, "SIGTERM"), 0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await within(this.exited, 2000, "SIGKILL");
      }
      this.child = undefined;
    }
  }
}
