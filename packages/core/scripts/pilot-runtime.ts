import { strict as assert } from "node:assert";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import coreManifest from "../package.json";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../../", import.meta.url));
export const output = join(root, "dist/pilots");
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
assert.match(coreManifest.version, versionPattern);
const core = "stele-core-" + coreManifest.version + ".tgz";
export const image =
  "redis@sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99";
const projects = {
  atelier: ["application", "calendar", "bookings", "test/calendar.test"],
  vigie: ["application", "history", "feed", "test/readings.test"],
  atlas: ["application", "archive", "dataset", "reports", "test/reports.test"],
};
type Name = keyof typeof projects;
export const names = Object.keys(projects) as Name[];
// Atlas runs a closed-loop read benchmark separately from the fixed-rate pair.
export const loadPilots = ["atelier", "vigie"] as const;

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

type Dependencies = Record<string, string>;
type LockEntry = [
  string,
  {
    dependencies?: Dependencies;
    peerDependencies?: Dependencies;
    bin?: Dependencies;
  },
  string,
];

async function localPackage(name: string, archive: string) {
  const manifest = JSON.parse(
    command("tar", ["-xOzf", archive, "package/package.json"]),
  );
  assert.equal(manifest.name, name);
  const { dependencies, peerDependencies, bin } = manifest;
  const data = await readFile(archive);
  // Bun can reuse an older file: tarball from its cache when the path stays the same.
  const checksum = createHash("sha256").update(data).digest("hex");
  const vendor =
    "vendor/" +
    name.replace("@progchris/", "progchris-") +
    "-" +
    checksum +
    ".tgz";
  const entry: LockEntry = [
    name + "@" + vendor,
    { dependencies, peerDependencies, bin },
    "sha512-" + createHash("sha512").update(data).digest("base64"),
  ];
  return { name, archive, vendor, entry, checksum };
}

type LocalPackage = Awaited<ReturnType<typeof localPackage>>;

export class Distribution {
  constructor(readonly stage: string) {}
  private async filename(name: Name) {
    const { version } = await Bun.file(
      join(root, "pilots", name, "package.json"),
    ).json();
    assert.match(version, versionPattern);
    return name + "-" + version + ".tgz";
  }

  private async manifests(
    directory: string,
    direct: LocalPackage[],
    tools: LocalPackage[],
  ) {
    const manifest = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const source = await readFile(join(directory, "bun.lock"), "utf8");
    const lock = Bun.JSONC.parse(source) as {
      packages: Record<string, LockEntry>;
      workspaces: Record<string, { dependencies: Dependencies }>;
      overrides?: Dependencies;
    };
    const workspace = lock.workspaces[""]!;
    assert.deepEqual(workspace.dependencies, manifest.dependencies);
    assert.match(
      manifest.dependencies["stele-core"],
      /^file:vendor\/stele-core-[a-f0-9]{64}\.tgz$/,
    );
    // Preserve all locked registry packages, including transitive versions
    // and integrity. Pilots prepared before extraction only have the core.
    const overrides: Dependencies = { ...manifest.overrides };
    assert.deepEqual(lock.overrides ?? {}, overrides);
    const external = (dependencies: Dependencies = {}) =>
      Object.fromEntries(
        Object.entries(dependencies).filter(
          ([dep]) => !tools.some((tool) => tool.name === dep),
        ),
      );
    for (const { name, entry } of [...direct, ...tools]) {
      const current = lock.packages[name];
      const reference: string | undefined =
        manifest.dependencies[name] ?? overrides[name];
      const path = reference?.slice(5);
      if (current || path) {
        assert.ok(
          current &&
            reference?.startsWith("file:vendor/") &&
            current[0] === name + "@" + path,
          "Missing local " + name + " in pilot lock",
        );
        assert.match(current[2], /^sha512-[A-Za-z0-9+/]{86}==$/);
      }
      assert.deepEqual(
        external(current?.[1].dependencies),
        external(entry[1].dependencies),
        "Review the pilot dependency graph for " + name,
      );
      lock.packages[name] = entry;
    }
    for (const { name, vendor } of direct) {
      manifest.dependencies[name] = "file:" + vendor;
      workspace.dependencies[name] = "file:" + vendor;
    }
    for (const { name, vendor } of tools) overrides[name] = "file:" + vendor;
    manifest.overrides = overrides;
    lock.overrides = overrides;
    return {
      manifest: JSON.stringify(manifest, null, 2) + "\n",
      lock: JSON.stringify(lock, null, 2) + "\n",
    };
  }

  private async pack(directory: string) {
    const path = join(root, "packages", directory);
    const { name, version } = await Bun.file(join(path, "package.json")).json();
    assert.match(version, versionPattern);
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
      path,
    );
    return localPackage(name, join(this.stage, name + "-" + version + ".tgz"));
  }

  async build(selection: readonly Name[], prepare = false) {
    // Benchmark containers only include the prepared archives and the runtime.
    const { packTooling } = await import("./tooling-archives");
    const framework = await this.pack("core");
    const sse = selection.includes("vigie")
      ? await this.pack("stele-sse")
      : undefined;
    if (sse)
      assert.deepEqual(sse.entry[1].peerDependencies, {
        "stele-core": coreManifest.version,
      });
    const tools = await Promise.all(
      Object.entries(packTooling(this.stage)).map(([name, reference]) =>
        localPackage(name, reference.slice(5)),
      ),
    );
    const checksums = [framework.checksum + "  " + core];
    const archives = [core];
    const staging = join(this.stage, "sources");
    for (const name of selection) {
      const directory = join(root, "pilots", name);
      const project = join(staging, name);
      const direct = name === "vigie" && sse ? [framework, sse] : [framework];
      const packages = [...direct, ...tools];
      const { manifest, lock } = await this.manifests(directory, direct, tools);
      const sources = [
        ".env.example",
        ".gitignore",
        "README.md",
        "tsconfig.json",
        "inspect.ts",
        "main.ts",
        ...(name === "atlas" ? ["seed.ts"] : []),
        ...projects[name].map(
          (path) => (path.startsWith("test/") ? "" : "src/") + path + ".ts",
        ),
      ];
      for (const source of sources) {
        const to = join(project, source);
        await mkdir(dirname(to), { recursive: true });
        await copyFile(join(directory, source), to);
      }
      for (const target of prepare ? [project, directory] : [project]) {
        await mkdir(join(target, "vendor"), { recursive: true });
        for (const { archive, vendor } of packages)
          await copyFile(archive, join(target, vendor));
        await writeFile(join(target, "package.json"), manifest);
        await writeFile(join(target, "bun.lock"), lock);
      }
      const files = [
        ...sources,
        "package.json",
        "bun.lock",
        ...packages.map(({ vendor }) => vendor),
      ];
      // ustar embeds each file's mtime. Normalize only the staged copies.
      for (const file of files) await utimes(join(project, file), 0, 0);
      const filename = await this.filename(name);
      archives.push(filename);
      const payload = join(this.stage, name + ".tar");
      command(
        "tar",
        [
          "--format=ustar",
          "-cf",
          payload,
          ...files.map((file) => name + "/" + file),
        ],
        staging,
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
    return { archives, checksums };
  }

  async create(prepare = false, selection: readonly Name[] = names) {
    const { archives, checksums } = await this.build(selection, prepare);
    await mkdir(output, { recursive: true });
    for (const filename of archives)
      await copyFile(join(this.stage, filename), join(output, filename));
    await writeFile(join(output, "SHA256SUMS"), checksums.join("\n") + "\n");
    return checksums;
  }
  async install(name: Name, redisUrl: string) {
    const file = join(this.stage, await this.filename(name));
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
    const { tooling } = await import("./tooling-archives");
    for (const { name, version } of tooling) {
      const tool = await Bun.file(
        join(cwd, "node_modules", name, "package.json"),
      ).json();
      assert.equal(tool.name, name);
      assert.equal(tool.version, version);
    }
    const installed = join(cwd, "node_modules/stele-core");
    assert.equal(
      await realpath(installed),
      join(await realpath(cwd), "node_modules/stele-core"),
    );
    const manifest = await Bun.file(join(installed, "package.json")).json();
    assert.equal(manifest.name, "stele-core");
    assert.equal(manifest.version, coreManifest.version);
    const extension = join(cwd, "node_modules/stele-sse");
    if (name === "vigie") {
      const sse = await Bun.file(join(extension, "package.json")).json();
      assert.equal(sse.name, "stele-sse");
      assert.equal(sse.peerDependencies["stele-core"], manifest.version);
      assert.equal(
        await realpath(Bun.resolveSync("stele-core", extension)),
        await realpath(join(installed, "index.ts")),
      );
    } else
      assert.equal(
        await Bun.file(join(extension, "package.json")).exists(),
        false,
      );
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
    if (name === "atlas") {
      const reports = "/hotels/{hotel}/reports";
      for (const suffix of ["", "/all", "/{id}"])
        assert.ok(schema.paths[reports + suffix].get.responses[200]);
      const params = schema.paths[reports].get.parameters;
      for (const name of ["page", "limit"])
        assert.ok(
          params.some(
            (p: { name: string; in: string }) =>
              p.name === name && p.in === "query",
          ),
        );
    } else {
      const route =
        name === "atelier" ? "/bookings" : "/stations/{station}/readings";
      assert.equal(schema.paths[route].post.requestBody.required, true);
      if (name === "vigie") {
        assert.ok(
          schema.paths["/stations/{station}/snapshot"].get.responses[200],
        );
        const events = schema.paths["/stations/{station}/events"].get;
        assert.ok(events.responses[200]);
        for (const [location, name] of [
          ["query", "v"],
          ["query", "after"],
          ["header", "last-event-id"],
        ])
          assert.ok(
            events.parameters.some(
              (p: { name: string; in: string }) =>
                p.name === name && p.in === location,
            ),
          );
      }
    }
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
  get pid() {
    assert.ok(this.child?.pid);
    return this.child.pid;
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
