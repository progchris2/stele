import { describe, expect, it, vi } from "vitest";
import {
  Application,
  Controller,
  Guard,
  HttpContext,
  HttpException,
  InMemoryLoggerAdapter,
  Middleware,
  Module,
  RouteGroup,
  Service,
  Token,
  Validator,
  bind,
  factory,
  value,
  type Router,
  type Next,
  type Inject,
} from "../index";
import { Injection } from "../application/injection";

const settings = { logger: new InMemoryLoggerAdapter("error") };
const input = (id = "test") => new Request("http://local/" + id);

describe("HTTP injection scopes", () => {
  it.each([false, true])(
    "isolates concurrent requests across the entire pipeline (network=%s)",
    async (network) => {
      const port = new Token<{ id: string }>("identity");
      const sequence = new Token<number>("sequence");
      const tenant = new Token<string>("tenant");
      const events: string[] = [];
      let requests = 0,
        ids = 0;
      class Shared extends Service {
        static readonly inject = [
          HttpContext,
          sequence,
        ] as const satisfies Inject<typeof Shared>;
        constructor(
          readonly ctx: HttpContext,
          readonly n: number,
        ) {
          super();
        }
        override async start() {
          events.push("+" + this.n);
        }
        override async stop() {
          events.push("-" + this.n);
        }
      }
      class Session extends Middleware {
        static readonly inject = [Shared] as const;
        constructor(readonly shared: Shared) {
          super();
        }
        async handle(ctx: HttpContext, next: Next) {
          ctx.state.set("shared", this.shared);
          return next.run();
        }
      }
      class Auth extends Guard {
        static readonly inject = [Shared, HttpContext] as const;
        constructor(
          readonly shared: Shared,
          readonly context: HttpContext,
        ) {
          super();
        }
        allows(ctx: HttpContext) {
          ctx.state.set("user", ctx.pathname.slice(1));
          return (
            ctx.pathname !== "/denied" &&
            this.shared === ctx.state.get("shared") &&
            this.context === ctx
          );
        }
      }
      class Lookup {
        constructor(
          readonly identity: { id: string },
          readonly org: string,
        ) {}
      }
      const ready = Promise.withResolvers<void>();
      class Show extends Controller {
        static readonly inject = [
          Lookup,
          port,
          Shared,
          sequence,
          HttpContext,
        ] as const satisfies Inject<typeof Show>;
        constructor(
          readonly lookup: Lookup,
          readonly identity: { id: string },
          readonly shared: Shared,
          readonly n: number,
          readonly context: HttpContext,
        ) {
          super();
        }
        async show(ctx: HttpContext) {
          if (requests === 2) ready.resolve();
          await ready.promise;
          return {
            id: this.identity.id,
            tenant: this.lookup.org,
            same:
              this.context === ctx &&
              this.shared.ctx === ctx &&
              this.shared === ctx.state.get("shared") &&
              this.identity === this.lookup.identity &&
              this.shared.n === this.n,
          };
        }
      }
      class Routes extends RouteGroup {
        override readonly guards = [Auth];
        register(router: Router) {
          router.get("/:id", Show, "show");
        }
      }
      const lookup = bind(Lookup, Lookup, [port, tenant]);
      class App extends Application {
        override readonly middleware = [Session];
        override readonly groups = [Routes];
        override readonly services = [Shared];
        override readonly providers = [
          lookup.singleton(),
          factory(
            port,
            (ctx) => {
              requests++;
              return { id: String(ctx.state.get("user")) };
            },
            [HttpContext],
          ).request(),
          factory(sequence, () => ++ids).request(),
          value(tenant, "acme"),
        ];
      }
      const app = new App(settings);
      const info = (await app.inspect()).routes[0];
      expect(info).toMatchObject({
        controller: "Show",
        middleware: ["Session"],
        guards: ["Auth"],
      });
      if (network) await app.listen(0);
      else await app.start();
      const send = (id: string) =>
        network
          ? fetch("http://127.0.0.1:" + app.port + "/" + id)
          : app.fetch(input(id));
      try {
        expect([requests, ids]).toEqual([0, 0]);
        const rejected = await send("denied");
        expect(rejected.status).toBe(403);
        await rejected.text();
        expect(requests).toBe(0);
        expect(events).toEqual(["+1", "-1"]);
        const results = await Promise.all(
          ["a", "b"].map(async (id) => (await send(id)).json()),
        );
        expect(results).toEqual(
          ["a", "b"].map((id) => ({ id, tenant: "acme", same: true })),
        );
        expect(events.slice(2, 4)).toEqual(["+2", "+3"]);
        expect(events.slice(4).sort()).toEqual(["-2", "-3"]);
        expect([requests, ids]).toEqual([2, 3]);
      } finally {
        ready.resolve();
        await app.stop();
      }
    },
  );

  it("allocates a transient per injection with its consumer's lifetime and propagates context through transient edges", async () => {
    const resource = new Token<Service>("resource");
    const counter = new Token<number>("counter");
    const events: string[] = [];
    let next = 0;
    class Resource extends Service {
      readonly id = ++next;
      override async start() {
        events.push("+" + this.id);
      }
      override async stop() {
        events.push("-" + this.id);
      }
    }
    class Global extends Service {
      static readonly inject = [resource] as const;
      constructor(readonly resource: Service) {
        super();
      }
    }
    class Handler extends Controller {
      static readonly inject = [
        Global,
        resource,
        resource,
        counter,
        counter,
      ] as const;
      constructor(
        readonly global: Global,
        readonly a: Service,
        readonly b: Service,
        readonly first: number,
        readonly second: number,
      ) {
        super();
      }
      show() {
        return [
          this.a !== this.b && this.a !== this.global.resource,
          this.first,
          this.second,
        ];
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/:id", Handler, "show");
      }
    }
    const definition = bind(resource, Resource);
    class App extends Application {
      override readonly providers = [
        definition.transient(),
        factory(counter, (ctx) => Number(ctx.pathname.slice(1)) + ++calls, [
          HttpContext,
        ]).transient(),
      ];
      override readonly groups = [Routes];
    }
    let calls = 0;
    const app = new App(settings);
    await app.start();
    try {
      expect(definition.scope).toBe("singleton");
      expect(events).toEqual(["+1"]);
      expect(await (await app.fetch(input("10"))).json()).toEqual([
        true,
        11,
        12,
      ]);
      expect(await (await app.fetch(input("20"))).json()).toEqual([
        true,
        23,
        24,
      ]);
      expect(events).toEqual([
        "+1",
        "+2",
        "+3",
        "-3",
        "-2",
        "+4",
        "+5",
        "-5",
        "-4",
      ]);
    } finally {
      await app.stop();
    }
    expect(events.at(-1)).toBe("-1");
  });

  it("stops partially started services in reverse order and cleans up on action failures", async () => {
    const events: string[] = [];
    class Base extends Service {
      static readonly inject = [HttpContext] as const;
      constructor(readonly ctx: HttpContext) {
        super();
      }
      override async start() {
        events.push("base");
      }
      override async stop() {
        events.push("-base");
      }
    }
    class Work extends Service {
      static readonly inject = [Base] as const;
      constructor(readonly base: Base) {
        super();
      }
      override async start() {
        events.push("work");
        if (this.base.ctx.pathname === "/start") throw new Error("failed");
      }
      override async stop() {
        events.push("-work");
        if (this.base.ctx.pathname === "/stop") throw new Error("cleanup");
      }
    }
    class Show extends Controller {
      static readonly inject = [Work] as const;
      constructor(readonly work: Work) {
        super();
      }
      show() {
        if (this.work.base.ctx.pathname === "/throw")
          throw HttpException.forbidden();
        return "ok";
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/:id", Show, "show");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const app = new App(settings);
    await app.start();
    try {
      for (const [path, status] of [
        ["start", 500],
        ["throw", 403],
        ["stop", 500],
        ["ok", 200],
      ] as const) {
        expect((await app.fetch(input(path))).status).toBe(status);
        expect(events.splice(0)).toEqual(["base", "work", "-work", "-base"]);
      }
    } finally {
      await app.stop();
    }
  });

  it("keeps request services until tracked work and their cleanup settle during shutdown", async () => {
    const producer = Promise.withResolvers<void>();
    const closing = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    const events: string[] = [];
    class Global extends Service {
      override async stop() {
        events.push("singleton");
      }
    }
    class Session extends Service {
      static readonly inject = [HttpContext, Global] as const;
      constructor(
        readonly ctx: HttpContext,
        readonly parent: Global,
      ) {
        super();
      }
      override async stop() {
        closing.resolve();
        await cleanup.promise;
        events.push("request");
      }
    }
    class Show extends Controller {
      static readonly inject = [Session] as const;
      constructor(readonly session: Session) {
        super();
      }
      show() {
        return this.session.ctx.track(new Response("body"), producer.promise);
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/:id", Show, "show");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const app = new App(settings);
    await app.start();
    try {
      const response = await app.fetch(input());
      expect(await response.text()).toBe("body");
      const stopped = app.stop();
      expect(events).toEqual([]);
      producer.resolve();
      await closing.promise;
      expect(events).toEqual([]);
      cleanup.resolve();
      await stopped;
      expect(events).toEqual(["request", "singleton"]);
    } finally {
      producer.resolve();
      cleanup.resolve();
      await app.stop();
    }
  });

  it("validates unused graphs, startup-only components and the reserved context key", async () => {
    const a = new Token<string>("A");
    const b = new Token<string>("B");
    class App extends Application {
      override readonly providers = [
        factory(a, (text) => text, [b]).request(),
        factory(b, (text) => text, [a]).transient(),
      ];
    }
    await expect(new App(settings).inspect()).rejects.toThrow("A -> B -> A");
    class Feature extends Module {
      static readonly inject = [HttpContext] as const;
      constructor(readonly ctx: HttpContext) {
        super();
      }
    }
    class Invalid extends Application {
      override readonly modules = [Feature];
    }
    await expect(new Invalid(settings).start()).rejects.toThrow(
      "Feature requires request scope",
    );
    expect(() => Reflect.apply(value, undefined, [HttpContext, {}])).toThrow(
      "provider key",
    );
    class Schema extends Validator {
      static readonly inject = [HttpContext] as const;
      constructor(readonly ctx: HttpContext) {
        super();
      }
      readonly schemas = {};
    }
    class Show extends Controller {
      show() {}
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/", Show, "show", { validator: Schema });
      }
    }
    class InvalidSchema extends Application {
      override readonly groups = [Routes];
    }
    await expect(new InvalidSchema(settings).inspect()).rejects.toThrow(
      "Schema requires request scope",
    );
  });

  it("does not allocate request scopes or resolve dependencies on singleton routes", async () => {
    const createScope = vi.spyOn(Injection.prototype, "request");
    const make = vi.fn(() => "fixed");
    const key = new Token<string>("key");
    class Show extends Controller {
      static readonly inject = [key] as const;
      constructor(readonly text: string) {
        super();
      }
      show() {
        return this.text;
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/:id", Show, "show");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
      override readonly providers = [factory(key, make).singleton()];
    }
    const app = new App(settings);
    try {
      await app.start();
      for (let i = 0; i < 100; i++)
        expect(await (await app.fetch(input())).text()).toBe("fixed");
      expect(createScope).not.toHaveBeenCalled();
      expect(make).toHaveBeenCalledTimes(1);
    } finally {
      createScope.mockRestore();
      await app.stop();
    }
  });
});
