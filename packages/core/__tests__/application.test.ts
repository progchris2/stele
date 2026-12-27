import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  Guard,
  HttpContext,
  HttpException,
  Logger,
  Metrics,
  Middleware,
  Module,
  Next,
  Probe,
  QuotaStore,
  RouteGroup,
  Router,
  Service,
  ServiceOverride,
  Validator,
  ConfigService,
  InMemoryLoggerAdapter,
} from "../index";

const settings = {
  config: new ConfigService({ HOST: "127.0.0.1" }),
  logger: new InMemoryLoggerAdapter(),
};

describe("Stele application", () => {
  it("uses the same typed application in memory and on a real port, with fresh dependencies", async () => {
    const events: string[] = [];
    class Store extends Service {
      calls = 0;
      override async start() {
        events.push("start");
      }
      override async stop() {
        events.push("stop");
      }
    }
    class Users extends Service {
      static readonly inject = [Store];
      constructor(readonly store: Store) {
        super();
      }
      override async start() {
        events.push("users:start");
      }
      override async stop() {
        events.push("users:stop");
      }
    }
    class Input extends Validator {
      readonly schemas = {
        body: {
          "~standard": {
            version: 1 as const,
            vendor: "fixture",
            async validate(value: unknown) {
              return typeof value === "number"
                ? { value: value + 1 }
                : { issues: [{ message: "hidden" }] };
            },
          },
        },
      };
    }
    class UsersController extends Controller {
      static readonly inject = [Users, Store] as const;
      constructor(
        private users: Users,
        private store: Store,
      ) {
        super();
      }
      save(ctx: HttpContext<"/:id", Input>) {
        expect(this.users.store).toBe(this.store);
        const count: number = ctx.validated.body;
        return {
          id: ctx.params.id,
          count,
          hits: ++this.store.calls,
          requestId: ctx.requestId,
        };
      }
    }
    class Auth extends Guard {
      allows(ctx: HttpContext) {
        return ctx.headers.get("authorization") === "allowed";
      }
    }
    class Trace extends Middleware {
      async handle(ctx: HttpContext, next: Next) {
        const response = await next.run();
        response.headers.set("x-path", ctx.pathname);
        return response;
      }
    }
    class Routes extends RouteGroup {
      override readonly prefix = "/users";
      override readonly guards = [Auth];
      register(router: Router) {
        router.post("/:id", UsersController, "save", {
          middleware: [Trace],
          validator: Input,
        });
      }
    }
    class UsersModule extends Module {
      override readonly groups = [Routes];
    }
    class App extends Application {
      override readonly modules = [UsersModule];
    }
    const app = new App(settings);
    for (const network of [false, true]) {
      await (network ? app.listen(0) : app.start());
      try {
        const send = (body: string, auth = "allowed") => {
          const request = new Request(
            "http://127.0.0.1:" + (app.port ?? 80) + "/users/42",
            {
              method: "POST",
              body,
              headers: {
                "content-type": "application/json",
                authorization: auth,
              },
            },
          );
          return network ? fetch(request) : app.fetch(request);
        };
        expect((await send("invalid", "denied")).status).toBe(403);
        const invalid = await send("false");
        expect(invalid.status).toBe(400);
        expect(await invalid.text()).not.toContain("hidden");
        const response = await send("2");
        expect(response.headers.get("x-path")).toBe("/users/42");
        expect(await response.json()).toEqual({
          id: "42",
          count: 3,
          hits: 1,
          requestId: response.headers.get("x-request-id"),
        });
      } finally {
        await app.stop();
      }
    }
    expect(events).toEqual([
      "start",
      "users:start",
      "users:stop",
      "stop",
      "start",
      "users:start",
      "users:stop",
      "stop",
    ]);
  });

  it("applies middleware in application, module, group and action order", async () => {
    const trace: string[] = [];
    class Trace extends Middleware {
      async handle(ctx: HttpContext, next: Next) {
        trace.push(this.constructor.name);
        ctx.state.set("count", trace.length);
        const response = await next.run();
        trace.push("-" + this.constructor.name);
        return response;
      }
    }
    class A extends Trace {}
    class B extends Trace {}
    class C extends Trace {}
    class D extends Trace {}
    class Show extends Controller {
      index(ctx: HttpContext) {
        return { count: ctx.state.get("count") };
      }
    }
    class Routes extends RouteGroup {
      override readonly middleware = [C];
      register(r: Router) {
        r.get("/", Show, "index", { middleware: [D] });
      }
    }
    class M extends Module {
      override readonly middleware = [B];
      override readonly groups = [Routes];
    }
    class App extends Application {
      override readonly middleware = [A];
      override readonly modules = [M];
    }
    const app = new App(settings);
    await app.start();
    try {
      expect(
        await (await app.fetch(new Request("http://test"))).json(),
      ).toEqual({ count: 4 });
      expect(trace).toEqual(["A", "B", "C", "D", "-D", "-C", "-B", "-A"]);
    } finally {
      await app.stop();
    }
  });

  it("rejects class lookalikes, callbacks, unknown methods and accessors before acquisition", async () => {
    class Show extends Controller {
      get invalid() {
        throw new Error("getter executed");
      }
      action() {
        return "ok";
      }
    }
    for (const [type, action, options] of [
      [() => {}, "index", {}],
      [{}, "index", {}],
      [Show, "constructor", {}],
      [Show, "invalid", {}],
      [Show, "unknown", {}],
      [Show, () => {}, {}],
      [Show, "action", { middleware: [async () => {}] }],
      [Show, "action", { guards: [{}] }],
      [Show, "action", { validator: {} }],
    ] as const) {
      class Routes extends RouteGroup {
        register(r: Router) {
          Reflect.apply(r.get, r, ["/", type, action, options]);
        }
      }
      class App extends Application {
        override readonly groups = [Routes];
      }
      await expect(new App(settings).start()).rejects.toThrow(
        /Expected|Unknown/,
      );
    }
    for (const key of [
      "modules",
      "groups",
      "services",
      "probes",
      "guards",
      "middleware",
    ] as const) {
      class Invalid extends Application {}
      const app = new Invalid(settings);
      Object.assign(app, { [key]: [{}] });
      await expect(app.start()).rejects.toThrow("Expected a class");
    }
  });

  it("rejects missing array slots before constructing a component", async () => {
    class Store extends Service {}
    let calls = 0;
    class Reader extends Service {
      static readonly inject: (typeof Store)[] = new Array(1);
      constructor(readonly store: Store) {
        super();
        calls++;
      }
    }
    class App extends Application {
      override readonly services = [Reader];
    }
    await expect(new App(settings).start()).rejects.toThrow("Reader.inject[0]");
    expect(calls).toBe(0);
  });

  it("rejects cyclic or missing constructor injection and rolls back acquisitions in reverse order", async () => {
    const calls: string[] = [];
    class A extends Service {
      static inject: (typeof A)[] = [];
      override async stop() {
        calls.push("A");
      }
    }
    class B extends Service {
      static inject = [A];
      constructor(readonly a: A) {
        super();
      }
      override async start() {
        throw new Error("broken");
      }
      override async stop() {
        calls.push("B");
      }
    }
    class App extends Application {
      override readonly services = [B];
    }
    const app = new App(settings);
    A.inject = [A];
    await expect(app.start()).rejects.toThrow("Circular");
    A.inject = [];
    B.inject = [];
    await expect(app.start()).rejects.toThrow("static inject");
    B.inject = [A];
    await expect(app.start()).rejects.toThrow("broken");
    expect(calls).toEqual(["B", "A"]);
  });

  it("supports class readiness, health withdrawal, and typed HTTP exceptions", async () => {
    let healthy = false;
    class DbProbe extends Probe {
      check() {
        return healthy;
      }
    }
    class Failure extends Controller {
      fail() {
        throw HttpException.unauthorized();
      }
    }
    class Failures extends RouteGroup {
      register(r: Router) {
        r.get("/error", Failure, "fail");
      }
    }
    class App extends Application {
      override readonly probes = [DbProbe];
      override readonly groups = [Failures];
    }
    const app = new App({ ...settings, probeCacheMs: 0 });
    const send = (path: string) => app.fetch(new Request("http://test" + path));
    expect(await app.ready()).toBe(false);
    await app.start();
    try {
      expect((await send("/health/live")).status).toBe(200);
      expect((await send("/health/ready")).status).toBe(503);
      healthy = true;
      expect((await send("/health/ready")).status).toBe(200);
      expect((await send("/error")).status).toBe(401);
    } finally {
      await app.stop();
    }
    await expect(send("/")).rejects.toThrow("not running");
  });

  it("awaits registration and freezes the route table before accepting work", async () => {
    let saved!: Router;
    class Greetings extends Controller {
      show() {
        return "welcome";
      }
    }
    class Routes extends RouteGroup {
      async register(router: Router) {
        saved = router;
        await Bun.sleep(1);
        router.get("/", Greetings, "show");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const app = new App(settings);
    await app.start();
    try {
      expect(await (await app.fetch(new Request("http://test"))).text()).toBe(
        "welcome",
      );
      expect(() => saved.get("/late", Greetings, "show")).toThrow("closed");
    } finally {
      await app.stop();
    }
  });

  it("rejects callback fields even in subclasses, including on an empty group", async () => {
    class Callback extends Middleware {
      handle = () => new Response("no");
    }
    class Empty extends RouteGroup {
      override readonly middleware = [Callback];
      register() {}
    }
    class App extends Application {
      override readonly groups = [Empty];
    }
    await expect(new App(settings).start()).rejects.toThrow("Callback.handle");
    class Action extends Controller {
      show = () => "no";
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/", Action, "show");
      }
    }
    class WithAction extends Application {
      override readonly groups = [Routes];
    }
    await expect(new WithAction(settings).start()).rejects.toThrow(
      "Action.show",
    );
  });

  it("drains producers even when middleware replaces a response without awaiting next", async () => {
    const work = Promise.withResolvers<void>();
    let continuation!: Next;
    let stopped = false;
    class Used extends Service {
      override async stop() {
        stopped = true;
      }
    }
    class Replace extends Middleware {
      handle(_ctx: HttpContext, next: Next) {
        continuation = next;
        void next.run();
        return new Response("replacement");
      }
    }
    class Show extends Controller {
      async show(context: HttpContext) {
        await Bun.sleep(1);
        return context.track(new Response("original"), work.promise);
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/", Show, "show", { middleware: [Replace] });
      }
    }
    class App extends Application {
      override readonly services = [Used];
      override readonly groups = [Routes];
    }
    const app = new App(settings);
    await app.start();
    try {
      const result = await app.fetch(new Request("http://test"));
      expect(await result.text()).toBe("replacement");
      expect(() => continuation.run()).toThrow("only allowed once");
      void app.stop();
      await Bun.sleep(5);
      expect(app.hasPendingWork()).toBe(true);
      expect(stopped).toBe(false);
    } finally {
      work.resolve();
      await app.stop();
    }
    expect(stopped).toBe(true);
  });

  it("injects and drains a class quota store on the real transport", async () => {
    const calls: string[] = [];
    class Store extends QuotaStore {
      override async start() {
        calls.push("start");
      }
      consume() {
        calls.push("consume");
        return 1000;
      }
      override async stop() {
        calls.push("stop");
      }
    }
    class App extends Application {}
    const app = new App({
      ...settings,
      rateLimit: { limit: 1, windowMs: 1000, store: Store },
    });
    await app.listen(0);
    try {
      const response = await fetch("http://127.0.0.1:" + app.port + "/");
      expect(response.status).toBe(429);
      expect(app.metrics).toContain("stele_quota_rejected_total 1");
    } finally {
      await app.stop();
    }
    expect(calls).toEqual(["start", "consume", "stop"]);
  });

  it("resolves ServiceOverride(Logger, CustomLogger) and injects the custom logger into a dependent service", async () => {
    const adapter = new InMemoryLoggerAdapter();
    class CustomLogger extends Logger {
      static override inject = [] as const;
      constructor() {
        super(adapter);
      }
    }
    expect(() => new ServiceOverride(Logger, CustomLogger)).not.toThrow();
    const override = new ServiceOverride(Logger, CustomLogger);
    expect(override.service).toBe(Logger);
    expect(override.replacement).toBe(CustomLogger);

    let injected: Logger | undefined;
    class LogConsumer extends Service {
      static inject = [Logger] as const;
      constructor(readonly logger: Logger) {
        super();
        injected = logger;
      }
    }
    class App extends Application {
      override readonly services = [LogConsumer];
    }
    const app = new App({ ...settings, overrides: [override] });
    await app.start();
    await app.stop();
    expect(injected).toBeInstanceOf(CustomLogger);
  });

  it("resolves ServiceOverride(Metrics, CustomMetrics) and injects the custom metrics into a dependent service", async () => {
    class CustomMetrics extends Metrics {
      static override inject = [] as const;
      override render() {
        return "custom\n";
      }
    }
    expect(() => new ServiceOverride(Metrics, CustomMetrics)).not.toThrow();
    const override = new ServiceOverride(Metrics, CustomMetrics);
    expect(override.service).toBe(Metrics);
    expect(override.replacement).toBe(CustomMetrics);

    let injected: Metrics | undefined;
    class MetricsConsumer extends Service {
      static inject = [Metrics] as const;
      constructor(readonly metrics: Metrics) {
        super();
        injected = metrics;
      }
    }
    class App extends Application {
      override readonly services = [MetricsConsumer];
    }
    const app = new App({ ...settings, overrides: [override] });
    await app.start();
    await app.stop();
    expect(injected).toBeInstanceOf(CustomMetrics);
  });
});
