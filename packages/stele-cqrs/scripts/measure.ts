import assert from "node:assert/strict";
import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  OperationHandler,
  RouteGroup,
  Service,
  type Router,
} from "stele-core";

const modes = ["core", "cqrs"] as const;

async function measure(mode: (typeof modes)[number]) {
  let effects = 0;
  class Counter extends Service {
    async increment() {
      return ++effects;
    }
  }

  async function localCommand() {
    const { command, cqrs } = await import("stele-cqrs");
    class Increment extends OperationHandler<null, number> {
      static readonly inject = [Counter] as const;
      constructor(private readonly counter: Counter) {
        super();
      }
      handle() {
        return this.counter.increment();
      }
    }
    const increment = command({
      name: "counter.increment",
      parseInput(raw) {
        if (raw !== null) throw new TypeError();
        return raw;
      },
      parseOutput(raw) {
        if (typeof raw !== "number") throw new TypeError();
        return raw;
      },
      handler: Increment,
      access: "public",
    });
    const shop = cqrs({ messages: [increment] });
    return {
      transport: shop.transport,
      execute: () => shop.bus.execute(increment, null),
    };
  }

  const local = mode === "cqrs" ? await localCommand() : undefined;
  class Write extends Controller {
    static readonly inject = [Counter] as const;
    constructor(private readonly counter: Counter) {
      super();
    }
    async write() {
      const count = local
        ? await local.execute()
        : await this.counter.increment();
      return new Response(String(count));
    }
  }
  class Routes extends RouteGroup {
    register(router: Router) {
      router.post("/increment", Write, "write");
    }
  }
  class App extends Application {
    override readonly services = [Counter];
    override readonly groups = [Routes];
  }
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: local ? [local.transport] : [],
  });

  async function batch(calls: number) {
    const url = "http://127.0.0.1:" + app.port + "/increment";
    const initial = effects;
    const times: number[] = [];
    let errors = 0;
    for (let i = 1; i <= calls; i++) {
      const start = performance.now();
      try {
        const response = await fetch(url, {
          method: "POST",
          signal: AbortSignal.timeout(2000),
        });
        const body = await response.text();
        times.push(performance.now() - start);
        assert.equal(response.status, 200);
        assert.equal(body, String(initial + i));
        assert.equal(effects, initial + i);
      } catch (error) {
        if (++errors === 1) console.error(error);
      }
    }
    assert.equal(errors, 0);
    const pending = app.hasPendingWork();
    assert.equal(pending, false);
    // Detect a route that accidentally bypasses the bus in the CQRS process.
    const metric =
      'stele_operation_duration_seconds_count{transport="cqrs",outcome="success"}';
    const successes = app.metrics
      .split("\n")
      .find((line) => line.startsWith(metric));
    assert.equal(successes, local ? metric + " " + effects : undefined);
    times.sort((a, b) => a - b);
    return {
      calls,
      effects: effects - initial,
      errors,
      pending,
      p95Ms: times[Math.ceil(calls * 0.95) - 1],
      rssBytes: process.memoryUsage().rss,
    };
  }

  try {
    await app.listen(0);
    const warmup = await batch(100);
    const series = [];
    for (let i = 0; i < 3; i++) series.push(await batch(1000));
    console.log(JSON.stringify({ mode, pid: process.pid, warmup, series }));
  } finally {
    await app.stop();
    assert.equal(app.hasPendingWork(), false);
  }
}

const mode = process.argv[2];
if (mode === "core" || mode === "cqrs") {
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
