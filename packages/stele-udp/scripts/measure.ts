import assert from "node:assert/strict";
import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  RouteGroup,
  type HttpContext,
  type Router,
} from "stele-core";

const modes = ["core", "udp"] as const;

class Echo extends Controller {
  async echo(ctx: HttpContext) {
    return new Response(await ctx.request.text());
  }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/echo", Echo, "echo");
  }
}
class App extends Application {
  override readonly groups = [Routes];
}

async function measure(mode: (typeof modes)[number]) {
  // The Core process never imports UDP. The other process keeps a listener idle.
  let port = 0;
  const transports = [];
  if (mode === "udp") {
    const { udp } = await import("stele-udp");
    transports.push(
      udp({
        name: "idle",
        port: 0,
        onBound: (bound) => (port = bound),
        authenticate: "public",
        operations: [],
      }),
    );
  }
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports,
  });

  async function batch(calls: number) {
    const url = "http://127.0.0.1:" + app.port + "/echo";
    const times: number[] = [];
    let errors = 0;
    for (let i = 0; i < calls; i++) {
      const start = performance.now();
      try {
        const response = await fetch(url, {
          method: "POST",
          body: "A",
          signal: AbortSignal.timeout(2_000),
        });
        const result = await response.text();
        times.push(performance.now() - start);
        if (response.status !== 200 || result !== "A") errors++;
      } catch {
        errors++;
      }
    }
    times.sort((a, b) => a - b);
    const report = {
      calls,
      errors,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
      rssBytes: process.memoryUsage().rss,
    };
    assert.equal(errors, 0, JSON.stringify({ mode, ...report }));
    return report;
  }

  try {
    await app.listen(0);
    assert.equal(port > 0, mode === "udp");
    const warmup = await batch(100);
    const series = [];
    for (let i = 0; i < 3; i++) series.push(await batch(1_000));
    console.log(JSON.stringify({ mode, pid: process.pid, warmup, series }));
  } finally {
    await app.stop();
  }
}

const mode = process.argv[2];
if (mode === "core" || mode === "udp") {
  await measure(mode);
} else {
  for (const name of modes) {
    const child = Bun.spawnSync([process.execPath, import.meta.path, name], {
      stdout: "inherit",
      stderr: "inherit",
    });
    assert.equal(child.exitCode, 0, name + " measurement failed");
  }
}
