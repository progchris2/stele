import { describe, expect, it, vi } from "vitest";
import {
  Application,
  Controller,
  Service,
  ServiceOverride,
  ConfigService,
  RouteGroup,
  Router,
  Probe,
  HttpContext,
  InMemoryLoggerAdapter,
} from "../index";

const settings = {
  config: new ConfigService({ HOST: "127.0.0.1", REGION: "eu" }),
  logger: new InMemoryLoggerAdapter(),
};

describe("Stele 1.0 contracts", () => {
  it("injects configuration and a class replacement once per run", async () => {
    const events: string[] = [];
    class Store extends Service {
      static readonly inject = [ConfigService];
      constructor(readonly config: ConfigService) {
        super();
      }
      read() {
        return "real";
      }
    }
    class Fake extends Store {
      override async start() {
        events.push("start");
      }
      override async stop() {
        events.push("stop");
      }
      override read() {
        return this.config.getOrThrow("REGION");
      }
    }
    class Reader extends Controller {
      static readonly inject = [Store, Fake] as const;
      constructor(
        private a: Store,
        private b: Fake,
      ) {
        super();
      }
      read() {
        return { same: this.a === this.b, region: this.a.read() };
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/", Reader, "read");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const binding = new ServiceOverride(Store, Fake);
    const app = new App({ ...settings, overrides: [binding] });
    await app.start();
    try {
      expect(
        await (await app.fetch(new Request("http://test"))).json(),
      ).toEqual({ same: true, region: "eu" });
    } finally {
      await app.stop();
    }
    expect(events).toEqual(["start", "stop"]);
    await expect(
      new App({ ...settings, overrides: [binding, binding] }).start(),
    ).rejects.toThrow("Duplicate");
    expect(() =>
      Reflect.construct(ServiceOverride, [Store, () => ({})]),
    ).toThrow("subclass");
    await expect(
      new App({ ...settings, overrides: [{} as ServiceOverride] }).start(),
    ).rejects.toThrow("ServiceOverride");
  });

  it("withdraws an overdue startup, retains late work and rolls back before retry", async () => {
    const deferred = Promise.withResolvers<void>();
    const stopped = vi.fn(),
      later = vi.fn();
    class Slow extends Service {
      override start() {
        return deferred.promise;
      }
      override async stop() {
        stopped();
      }
    }
    class Later extends Service {
      override async start() {
        later();
      }
    }
    class App extends Application {
      override readonly services = [Slow, Later];
    }
    const app = new App({
      ...settings,
      startupTimeoutMs: 30,
      shutdownTimeoutMs: 20,
    });
    try {
      await expect(app.listen(0)).rejects.toThrow("startup deadline");
      expect(app.hasPendingWork()).toBe(true);
      await expect(app.stop()).rejects.toThrow("deadline");
      expect(app.port).toBeUndefined();
      expect(stopped).not.toHaveBeenCalled();
      expect(later).not.toHaveBeenCalled();
    } finally {
      deferred.resolve();
      await app.stop();
    }
    expect(stopped).toHaveBeenCalledOnce();
    expect(later).not.toHaveBeenCalled();
    await app.start();
    try {
      expect(await app.ready()).toBe(true);
    } finally {
      await app.stop();
    }
    expect(later).toHaveBeenCalledOnce();
  });

  it.each(["probe", "memory"])(
    "keeps dependencies until the actual %s operation settles",
    async (kind) => {
      const work = Promise.withResolvers<void>(),
        entered = Promise.withResolvers<void>();
      let signal: AbortSignal | undefined;
      const stopped = vi.fn();
      class Store extends Service {
        override async stop() {
          stopped();
        }
      }
      class Check extends Probe {
        async check() {
          entered.resolve();
          await work.promise;
          return true;
        }
      }
      class Read extends Controller {
        async show(context: HttpContext) {
          signal = context.signal;
          entered.resolve();
          await work.promise;
          return "ok";
        }
      }
      class Routes extends RouteGroup {
        register(router: Router) {
          router.get("/", Read, "show");
        }
      }
      class App extends Application {
        override readonly services = [Store];
        override readonly probes = [Check];
        override readonly groups = [Routes];
      }
      const app = new App({
        ...settings,
        probeBudgetMs: 10,
        shutdownTimeoutMs: 20,
      });
      await app.start();
      const result =
        kind === "probe"
          ? app.ready()
          : app.fetch(new Request("http://memory"));
      try {
        await entered.promise;
        if (kind === "probe") expect(await result).toBe(false);
        await expect(app.stop()).rejects.toThrow("still pending");
        expect(stopped).not.toHaveBeenCalled();
        if (kind === "memory") expect(signal?.aborted).toBe(true);
        expect(app.hasPendingWork()).toBe(true);
        await expect(app.start()).rejects.toThrow("retry");
      } finally {
        work.resolve();
        await result;
        await app.stop();
      }
      expect(stopped).toHaveBeenCalledOnce();
    },
  );

  it("validates response security headers and unambiguous CORS origins before startup", async () => {
    class App extends Application {}
    for (const security of [
      { permissionsPolicy: "bad\nvalue" },
      { contentSecurityPolicy: "" },
      { allowedOrigins: ["https://client.test/../"] },
    ]) {
      await expect(new App({ ...settings, security }).start()).rejects.toThrow(
        /header|origin/,
      );
    }
    const app = new App({ ...settings, security: { allowedOrigins: ["*"] } });
    await app.start();
    try {
      const bad = await app.fetch(
        new Request("http://test/health/live", {
          headers: { origin: "invalid" },
        }),
      );
      expect(bad.status).toBe(403);
      expect(bad.headers.has("access-control-allow-origin")).toBe(false);
    } finally {
      await app.stop();
    }
  });
});

it("rejects a callback field as application admission hook", async () => {
  class Invalid extends Application {
    protected override acceptsTraffic = () => true;
  }
  await expect(new Invalid(settings).start()).rejects.toThrow(
    "Invalid.acceptsTraffic",
  );
});

it("resolves the runtime catalogue without re-constructing a running graph", async () => {
  let constructed = 0;
  class Store extends Service {
    constructor() {
      super();
      constructed++;
    }
  }
  class App extends Application {
    override readonly services = [Store];
  }
  const app = new App(settings);
  await app.start();
  try {
    expect(await app.inspect()).toBe(await app.inspect());
    expect(constructed).toBe(1);
  } finally {
    await app.stop();
  }
});

it("exposes a bounded route inspection even if registration stalls", async () => {
  const registration = Promise.withResolvers<void>();
  class Blocked extends RouteGroup {
    register() {
      return registration.promise;
    }
  }
  class App extends Application {
    override readonly groups = [Blocked];
  }
  const app = new App({ ...settings, startupTimeoutMs: 15 });
  try {
    await expect(app.inspect()).rejects.toThrow("deadline");
  } finally {
    registration.resolve();
  }
  expect(app.port).toBeUndefined();
});
