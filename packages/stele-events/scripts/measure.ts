import assert from "node:assert/strict";
import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  RouteGroup,
  Service,
  type HttpContext,
  type Router,
} from "stele-core";

const modes = ["core", "events"] as const;

async function measure(mode: (typeof modes)[number]) {
  let effects = 0;
  let publish: ((body: string) => Promise<void>) | undefined;

  // Keep the extension out of the Core process, including its module graph.
  async function subscriber() {
    const { event, LocalEvents } = await import("stele-events");
    const echoed = event("Echoed", String);
    return class Subscriber extends Service {
      static readonly inject = [LocalEvents] as const;
      constructor(private readonly events: InstanceType<typeof LocalEvents>) {
        super();
      }
      override async start() {
        this.events.subscribe(echoed, () => {
          effects++;
        });
        publish = (body) => this.events.publish(echoed, body);
      }
    };
  }

  class Echo extends Controller {
    async echo(ctx: HttpContext) {
      const body = await ctx.request.text();
      if (publish) await publish(body);
      return new Response(body);
    }
  }
  class Routes extends RouteGroup {
    register(router: Router) {
      router.post("/echo", Echo, "echo");
    }
  }
  const services = mode === "events" ? [await subscriber()] : [];
  class App extends Application {
    override readonly services = services;
    override readonly groups = [Routes];
  }
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
  });

  async function batch(calls: number) {
    const url = "http://127.0.0.1:" + app.port + "/echo";
    const body = "A";
    const initial = effects;
    const times: number[] = [];
    let errors = 0;
    for (let i = 0; i < calls; i++) {
      const before = effects;
      const start = performance.now();
      try {
        const response = await fetch(url, {
          method: "POST",
          body,
          signal: AbortSignal.timeout(2000),
        });
        const result = await response.text();
        times.push(performance.now() - start);
        assert.equal(response.status, 200);
        assert.equal(result, body);
        assert.equal(effects - before, mode === "events" ? 1 : 0);
      } catch (error) {
        if (++errors === 1) console.error(error);
      }
    }
    times.sort((a, b) => a - b);
    const report = {
      calls,
      effects: effects - initial,
      errors,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
      rssBytes: process.memoryUsage().rss,
    };
    assert.equal(errors, 0, JSON.stringify({ mode, ...report }));
    return report;
  }

  try {
    await app.listen(0);
    const warmup = await batch(100);
    const series = [];
    for (let i = 0; i < 3; i++) series.push(await batch(1000));
    console.log(JSON.stringify({ mode, pid: process.pid, warmup, series }));
  } finally {
    await app.stop();
  }
}

const mode = process.argv[2];
if (mode === "core" || mode === "events") {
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
