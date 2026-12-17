import { describe, it, expect } from "vitest";
import {
  Application,
  ConfigService,
  Controller,
  RouteGroup,
  Router,
  Validator,
  HttpContext,
  InMemoryLoggerAdapter,
} from "../index";

const settings = {
  config: new ConfigService({ HOST: "127.0.0.1" }),
  logger: new InMemoryLoggerAdapter(),
};
const anyJson = {
  "~standard": {
    version: 1 as const,
    vendor: "test",
    validate(value: unknown) {
      return { value };
    },
  },
};
class Optional extends Validator {
  readonly schemas = { body: anyJson };
}
class Required extends Optional {
  override readonly bodyRequired = true;
}
class Example extends Controller {
  consume(context: HttpContext<"/", Optional>) {
    const generic: HttpContext = context;
    return { absent: generic.validated.body === undefined };
  }
  ok() {
    return { ok: true };
  }
}
class Inputs extends RouteGroup {
  register(router: Router) {
    router.post("/required", Example, "consume", { validator: Required });
    router.post("/optional", Example, "consume", { validator: Optional });
  }
}
class App extends Application {
  override readonly groups = [Inputs];
}

describe("pilot regressions", () => {
  it("requires a declared body even for a permissive schema and accepts explicit null", async () => {
    const app = new App(settings);
    const paths = (await app.inspect()).openApi({
      title: "Inputs",
      version: "1",
    }).paths;
    expect(paths["/required"]?.post?.requestBody?.required).toBe(true);
    expect(paths["/optional"]?.post?.requestBody?.required).toBeUndefined();
    await app.start();
    try {
      for (const path of ["required", "optional"]) {
        const url = "http://example.test/" + path;
        const empty = await app.fetch(new Request(url, { method: "POST" }));
        expect(empty.status).toBe(path === "required" ? 400 : 200);
        const explicit = await app.fetch(
          new Request(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "null",
          }),
        );
        expect(await explicit.json()).toEqual({ absent: false });
      }
    } finally {
      await app.stop();
    }
  });
  it("refuses a required body without a schema", async () => {
    class Invalid extends Validator {
      override readonly bodyRequired = true;
      readonly schemas = { params: anyJson };
    }
    class Group extends RouteGroup {
      register(router: Router) {
        router.post("/", Example, "ok", { validator: Invalid });
      }
    }
    class Bad extends Application {
      override readonly groups = [Group];
    }
    await expect(new Bad(settings).inspect()).rejects.toThrow("bodyRequired");
  });
  it("notifies tracked producers once per run without interrupting the request signal", async () => {
    const contexts: HttpContext[] = [];
    class Worker extends Controller {
      work(ctx: HttpContext) {
        contexts.push(ctx);
        const pending = Promise.withResolvers<void>();
        ctx.draining.addEventListener("abort", () => pending.resolve(), {
          once: true,
        });
        return ctx.track(new Response("ok"), pending.promise);
      }
    }
    class Group extends RouteGroup {
      register(router: Router) {
        router.get("/", Worker, "work");
      }
    }
    class WorkerApp extends Application {
      override readonly groups = [Group];
    }
    const app = new WorkerApp({ ...settings, shutdownTimeoutMs: 500 });
    for (let i = 0; i < 2; i++) {
      await app.start();
      await app.fetch(new Request("http://example.test/"));
      const context = contexts[i]!;
      expect(context.draining.aborted).toBe(false);
      const stop = app.stop();
      expect(context.draining.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      await stop;
      expect(app.hasPendingWork()).toBe(false);
    }
    expect(contexts[0]!.draining).not.toBe(contexts[1]!.draining);
  });
  it.each([
    [true, true],
    [false, true],
    [true, false],
  ])(
    "exempts only enabled GET probes when opted in (option %s, health %s)",
    async (excludeHealth, health) => {
      class Custom extends RouteGroup {
        register(router: Router) {
          router.get("/health/live", Example, "ok");
        }
      }
      class Server extends Application {
        override readonly groups = health ? [Inputs] : [Inputs, Custom];
      }
      const app = new Server({
        ...settings,
        health,
        rateLimit: {
          limit: 1,
          windowMs: 60000,
          ...(excludeHealth ? { excludeHealth } : {}),
        },
      });
      await app.listen(0);
      try {
        const url = "http://127.0.0.1:" + app.port;
        expect(
          (await fetch(url + "/optional", { method: "POST" })).status,
        ).toBe(200);
        const expected = health && excludeHealth ? 200 : 429;
        for (const path of ["/health/live", "/health/ready?client=test"])
          expect((await fetch(url + path)).status).toBe(expected);
        expect(
          (await fetch(url + "/health/live", { method: "POST" })).status,
        ).toBe(429);
        expect((await fetch(url + "/health/live/details")).status).toBe(429);
      } finally {
        await app.stop();
      }
    },
  );
});
