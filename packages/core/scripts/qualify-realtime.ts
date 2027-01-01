import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sockets from "../../stele-websocket/package.json";
import { packTooling } from "./tooling-archives";
import {
  Distribution,
  output,
  RedisFixture,
  Server,
  within,
} from "./pilot-runtime";

const station = "/stations/north";
const driver = join(import.meta.dir, "../../stele-sse/scripts/browser.mjs");

// Cut the upstream reader as soon as the first complete reading arrives.
// Preserve the original wire data, including its opaque ID, and make the
// native reconnection delay short enough for the local qualification.
async function disconnect(response: Response) {
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let frame = "";
  try {
    while (!/\nevent: reading\n[\s\S]*\n\n/.test(frame)) {
      const part = await reader.read();
      assert.ok(!part.done);
      frame += part.value;
      assert.ok(frame.length <= 65536, "Missing first Vigie reading");
    }
    return new Response("retry: 50\n\n" + frame, {
      headers: { "Content-Type": "text/event-stream" },
    });
  } finally {
    await reader.cancel();
  }
}

class Scenario {
  private readonly counts = { bun: 0, chromium: 0 };
  private readonly rounds = Array.from({ length: 4 }, () => ({
    arrivals: 0,
    ready: Promise.withResolvers<void>(),
  }));
  private readonly seen: unknown[] = [];
  private cursor = "";

  constructor(private readonly vigie: Server) {}

  private async write(temperature: number) {
    const response = await this.vigie.post(station + "/readings", {
      temperature,
      humidity: 45,
    });
    assert.equal(response.status, 201);
    return response.json();
  }

  private async snapshot() {
    const response = await this.vigie.get(station + "/snapshot");
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(result && typeof result === "object");
    assert.ok("samples" in result && Array.isArray(result.samples));
    assert.ok("cursor" in result && typeof result.cursor === "string");
    return { cursor: result.cursor, samples: result.samples };
  }

  async seed() {
    await this.write(10);
    this.cursor = (await this.snapshot()).cursor;
  }

  private async advance(round: number) {
    if (round === 2) {
      // The confirmed second reading must fall out of the 500-entry stream.
      for (let i = 0; i < 50; i++)
        await Promise.all(Array.from({ length: 10 }, () => this.write(20)));
      await this.write(21);
    } else {
      this.seen.push(await this.write(11 + round));
    }
    this.cursor = (await this.snapshot()).cursor;
  }

  async events(runtime: keyof typeof this.counts, request: Request) {
    const round = this.counts[runtime]++;
    const barrier = this.rounds[round];
    assert.ok(barrier, "Unexpected reconnect loop");
    const { searchParams } = new URL(request.url);
    const lastId = request.headers.get("Last-Event-ID");
    assert.equal(searchParams.get("v"), "2");
    if (round === 1 || round === 2) {
      assert.equal(lastId, this.cursor, "Reconnect lost the confirmed cursor");
    } else {
      assert.equal(
        searchParams.get("after"),
        this.cursor,
        "Missing snapshot cursor",
      );
      assert.equal(lastId, runtime === "bun" ? this.cursor : null);
    }

    // Hold requests before forwarding them. Both clients have disconnected
    // or taken their snapshot, so the next write tests exactly that gap.
    if (++barrier.arrivals === 2) {
      await this.advance(round);
      barrier.ready.resolve();
    }
    await barrier.ready.promise;
    const upstream = await this.vigie.events(
      station + "/events?" + searchParams,
      request.signal,
      lastId ?? undefined,
    );
    assert.equal(upstream.status, 200);
    assert.match(
      upstream.headers.get("Content-Type") ?? "",
      /^text\/event-stream/,
    );
    return round < 2 ? disconnect(upstream) : upstream;
  }

  async verify(bun: unknown, chromium: unknown) {
    assert.deepEqual(this.counts, { bun: 4, chromium: 4 });
    assert.deepEqual(bun, chromium);
    const { samples } = await this.snapshot();
    assert.equal(samples.length, 20);
    const metrics = { active: 0, resumptions: 3, resets: 1 };
    assert.deepEqual(bun, {
      view: samples,
      seen: this.seen,
      snapshots: 2,
      metrics,
    });
    process.stdout.write(
      "Bun and Chromium matched Vigie after replay and retention. " +
        "Per client " +
        JSON.stringify(metrics) +
        "\n",
    );
  }
}

async function qualify(dir: string, vigie: Server) {
  const browser = Bun.resolveSync("stele-sse/browser", dir);
  const installedFetch = Bun.resolveSync("stele-sse/fetch", dir);
  const result = await Bun.build({ entrypoints: [browser], target: "browser" });
  assert.equal(result.outputs.length, 1);
  const bundle = await result.outputs[0]!.text();
  const scenario = new Scenario(vigie);
  await scenario.seed();
  const failure = Promise.withResolvers<never>();
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (pathname === "/")
        return new Response("<!doctype html>", {
          headers: { "Content-Type": "text/html" },
        });
      if (pathname === "/browser.js")
        return new Response(bundle, {
          headers: { "Content-Type": "text/javascript" },
        });
      if (pathname === "/snapshot") return vigie.get(station + "/snapshot");
      if (pathname === "/bun/events") return scenario.events("bun", request);
      if (pathname === "/chromium/events")
        return scenario.events("chromium", request);
      return new Response(null, { status: 404 });
    },
    error(error) {
      failure.reject(error);
      return new Response(null, { status: 500 });
    },
  });
  const children: Bun.Subprocess[] = [];
  async function run(executable: string, ...args: string[]) {
    const child = Bun.spawn([executable, driver, relay.url.origin, ...args], {
      cwd: dir,
      stdout: "pipe",
      stderr: "inherit",
    });
    children.push(child);
    const [exit, report] = await Promise.all([
      child.exited,
      child.stdout.text(),
    ]);
    assert.equal(exit, 0, "SSE client qualification failed");
    return JSON.parse(report);
  }
  try {
    const [bun, chromium] = await within(
      Promise.race([
        Promise.all([run(process.execPath, installedFetch), run("node")]),
        failure.promise,
      ]),
      45000,
      "SSE clients",
    );
    await scenario.verify(bun, chromium);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all([
      relay.stop(true),
      ...children.map((child) => child.exited),
    ]);
  }
}

// Run the drivers themselves outside the workspace. A cwd alone would still
// resolve imports relative to the original script and pick up workspace links.
async function qualifySockets(stage: string, load: boolean) {
  const dir = join(stage, "websocket");
  await mkdir(dir);
  const packages = join(import.meta.dir, "../..");
  const dependencies: Record<string, string> = {};
  for (const name of [
    "stele-core",
    "stele-transport",
    "stele-sse",
    "stele-websocket",
  ]) {
    const archive = join(dir, name + ".tgz");
    execFileSync(
      process.execPath,
      ["pm", "pack", "--filename", archive, "--ignore-scripts", "--quiet"],
      {
        cwd: join(packages, name === "stele-core" ? "core" : name),
      },
    );
    dependencies[name] = "file:./" + name + ".tgz";
  }
  await Bun.write(
    join(dir, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies,
      overrides: { ...dependencies, ...packTooling(dir) },
      ...(!load && {
        devDependencies: { playwright: sockets.devDependencies.playwright },
      }),
    }),
  );
  const root = join(packages, "stele-websocket");
  await copyFile(join(root, "tests/consumer.ts.txt"), join(dir, "consumer.ts"));
  for (const file of ["load.ts", "browser.mjs"])
    await copyFile(join(root, "scripts", file), join(dir, file));
  const run = (...args: string[]) =>
    execFileSync(process.execPath, args, {
      cwd: dir,
      timeout: 90_000,
      stdio: "inherit",
    });
  run("install", "--ignore-scripts");
  run("run", "consumer.ts");
  run("run", load ? "load.ts" : "browser.mjs");
}

async function qualifyVigie(stage: string, redis: RedisFixture) {
  const distribution = new Distribution(stage);
  await distribution.build(["vigie"]);
  await mkdir(output, { recursive: true });
  const redisUrl = await redis.start();
  await distribution.install("vigie", redisUrl);
  const dir = join(stage, "vigie");
  const vigie = new Server(dir, {
    API_TOKEN: randomUUID(),
    REDIS_URL: redisUrl,
    REDIS_PREFIX: randomUUID(),
    MAX_REQUESTS: "1000",
  });
  try {
    await vigie.start();
    await qualify(dir, vigie);
  } finally {
    await vigie.stop();
  }
}

const load = process.argv[2] === "--load";
const stage = await mkdtemp(join(tmpdir(), "stele-realtime-"));
const redis = new RedisFixture();
try {
  if (!load) await qualifyVigie(stage, redis);
  await qualifySockets(stage, load);
} finally {
  try {
    await redis.stop();
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
