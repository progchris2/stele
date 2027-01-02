import assert from "node:assert/strict";
import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  RouteGroup,
  type HttpContext,
  type Router,
  type TransportDefinition,
} from "stele-core";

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

async function batch(url: string, calls: number) {
  const times: number[] = [];
  let errors = 0;
  for (let i = 0; i < calls; i++) {
    const start = performance.now();
    const response = await fetch(url, {
      method: "POST",
      body: "A",
      signal: AbortSignal.timeout(2_000),
    });
    const data = await response.text();
    times.push(performance.now() - start);
    if (response.status !== 200 || data !== "A") errors++;
  }
  assert.equal(errors, 0);
  times.sort((a, b) => a - b);
  return {
    calls,
    errors,
    p95Ms: times[Math.ceil(calls * 0.95) - 1],
    rssBytes: process.memoryUsage().rss,
  };
}

async function measure(mode: "core" | "grpc") {
  // Keep the HTTP baseline in a process which never loads the gRPC engine.
  let port = 0;
  const transports: TransportDefinition[] = [];
  if (mode === "grpc") {
    const { reservationTransport } =
      await import("stele-grpc/examples/reservation");
    transports.push(reservationTransport((bound) => (port = bound)));
  }
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports,
  });
  try {
    await app.listen(0);
    assert.equal(port > 0, mode === "grpc");
    const rpcMethods = transports[0]?.operations?.length ?? 0;
    assert.equal(rpcMethods, mode === "grpc" ? 4 : 0);
    const url = "http://127.0.0.1:" + app.port + "/echo";
    const warmup = await batch(url, 100);
    const series = [];
    for (let i = 0; i < 3; i++) series.push(await batch(url, 1_000));
    console.log(
      JSON.stringify({ mode, pid: process.pid, rpcMethods, warmup, series }),
    );
  } finally {
    await app.stop();
  }
  assert.equal(app.hasPendingWork(), false);
}

const mode = process.argv[2];
if (mode === "core" || mode === "grpc") {
  await measure(mode);
} else {
  for (const name of ["core", "grpc"]) {
    const child = Bun.spawnSync([process.execPath, import.meta.path, name], {
      stdout: "inherit",
      stderr: "inherit",
    });
    assert.equal(child.exitCode, 0, name + " measurement failed");
  }
}
