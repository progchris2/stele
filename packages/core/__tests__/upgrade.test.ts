import { describe, expect, it } from "vitest";
import {
  Application,
  ConfigService,
  Controller,
  Guard,
  HttpContext,
  InMemoryLoggerAdapter,
  Logger,
  Middleware,
  RouteGroup,
  Service,
  UpgradeHandshake,
  type ErrorFormatter,
  type Next,
  type Router,
  type SessionGrant,
  type TransportDefinition,
  type UpgradeOptions,
} from "../index";
import {
  createHttpContainer,
  type HttpApplication,
} from "../DI/http-container";
import { Injection } from "../application/injection";
import { GroupRouter } from "../application/router";
import { compileTransports } from "../application/transport-registry";
import {
  dispatchUpgrade,
  registerUpgrade,
  takeUpgrade,
} from "../application/upgrade";
import type { Route } from "../router/definitions";
import { Router as HttpRouter } from "../router/router";

const origin = "https://shop.example";
const path = "/stock/live";
const logger = new InMemoryLoggerAdapter();
const expiresAtMs = Date.UTC(2100, 0);
const principal = { subject: "alice", tenant: "shop" };

class Authenticate extends UpgradeHandshake {
  static readonly inject = [HttpContext] as const;
  constructor(private readonly request: HttpContext) {
    super();
  }
  async accept(ctx: HttpContext) {
    if (ctx !== this.request) throw new Error("Missing request scope");
    return { principal: { ...principal }, expiresAtMs };
  }
}

const options = { handshake: Authenticate, origins: [origin] };
function definition(upgrade: UpgradeOptions = options): TransportDefinition {
  return {
    name: "stock",
    endpoint: { kind: "http", path, upgrade },
    operations: [],
    manifest: { name: "stock", version: "1.0.0", coreRange: "*" },
    create() {
      return {
        upgrade: {
          tryReserve: () => false,
          releaseReservation() {},
          open() {},
          message() {},
          drain() {},
          close() {},
        },
        async open() {},
        withdraw() {},
        async close() {},
        hasPendingWork: () => false,
      };
    },
  };
}

function request() {
  return new Request("http://localhost" + path, {
    headers: {
      origin,
      connection: "keep-alive, Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    },
  });
}

class App extends Application {}

// The listener owns the admitted request. Exercise that boundary with the real
// router, interceptor and security policy before there is a network adapter.
async function pipeline(
  scope: Application = new App(),
  upgrade: UpgradeOptions = options,
  allowedOrigins = ["*"],
  formatError?: ErrorFormatter,
) {
  const routes: Route[] = [];
  const group = new GroupRouter(
    new Injection(new ConfigService()),
    routes,
    [],
    [scope],
    "",
    new AbortController().signal,
    16384,
  );
  registerUpgrade(group, path, upgrade);
  group.close();
  const container = createHttpContainer({
    logger: new Logger(logger),
    httpSecurityPolicyOptions: { allowedOrigins },
    ...(formatError && { formatError }),
    problemDetails: true,
  });
  container.register("router", () => new HttpRouter(routes));
  const app = await container.resolve<HttpApplication>("app");
  return (input: Request) => dispatchUpgrade(input, () => app.dispatch(input));
}

describe("HTTP upgrades", () => {
  it.each(["/ws/", "/one//two"])(
    "rejects a noncanonical upgrade path %s during inspection",
    async (path) => {
      const app = new App({
        transports: [
          {
            ...definition(),
            endpoint: { kind: "http", path, upgrade: options },
          },
        ],
      });
      await expect(app.inspect()).rejects.toThrow(/canonical.*upgrade path/i);
      expect(app.port).toBeUndefined();
    },
  );

  it.each([
    ["get", path],
    ["head", path],
    ["get", "/stock/:item"],
  ] as const)("reserves after ordinary %s %s routes", async (method, route) => {
    class Read extends Controller {
      show() {
        return "ordinary";
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router[method](route, Read, "show");
      }
    }
    class Conflicting extends Application {
      override readonly groups = [Routes];
    }
    let upgrades = 0;
    await expect(
      new Conflicting({
        transports: [
          {
            ...definition(),
            create() {
              upgrades++;
              throw new Error();
            },
          },
        ],
      }).inspect(),
    ).rejects.toThrow(/Conflicting HTTP path/);
    expect(upgrades).toBe(0);
  });

  it("inspects the handshake graph without publishing or opening a route", async () => {
    let created = 0;
    const app = new App({
      health: false,
      transports: [
        {
          ...definition(),
          create() {
            created++;
            throw new Error();
          },
        },
      ],
    });
    expect((await app.inspect()).routes).toEqual([]);
    expect(app.port).toBeUndefined();
    expect(created).toBe(0);
    class MissingDependency extends UpgradeHandshake {
      constructor(readonly dependency: Service) {
        super();
      }
      async accept() {
        return { principal, expiresAtMs };
      }
    }
    for (const handshake of [
      MissingDependency,
      Service,
      class extends Service {},
    ]) {
      await expect(
        new App({
          transports: [
            definition({ ...options, handshake: handshake as never }),
          ],
        }).inspect(),
      ).rejects.toThrow();
    }
  });

  it("never returns a successful handshake from Application.fetch", async () => {
    class Check extends Guard {
      allows(ctx: HttpContext) {
        return !ctx.headers.has("x-deny");
      }
    }
    class Protected extends Application {
      override readonly guards = [Check];
    }
    const app = new Protected({
      logger,
      transports: [definition()],
      security: { allowedOrigins: [origin] },
    });
    await app.start();
    try {
      for (const input of [
        new Request(request().url),
        request(),
        new Request(request(), { method: "HEAD" }),
      ]) {
        const response = await app.fetch(input);
        expect(response.status).toBe(426);
        expect(response.headers.get("upgrade")).toBe("websocket");
      }
      const denied = request();
      denied.headers.set("x-deny", "true");
      expect((await app.fetch(denied)).status).toBe(403);
      expect(app.port).toBeUndefined();
    } finally {
      await app.stop();
    }
  });

  it("takes a frozen, minimal grant once after the HTTP response copies", async () => {
    const identity = { ...principal, secret: "private" };
    class Session extends UpgradeHandshake {
      async accept() {
        return { principal: identity, expiresAtMs, other: "private" };
      }
    }
    const dispatch = await pipeline(new App(), {
      ...options,
      handshake: Session,
    });
    const input = request();
    const { response, grant } = await dispatch(input);
    identity.subject = "mallory";
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(response.headers.has("x-request-id")).toBe(true);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(JSON.stringify([...response.headers])).not.toContain("alice");
    expect(grant).toEqual({ principal, expiresAtMs });
    expect(Object.isFrozen(grant)).toBe(true);
    expect(Object.isFrozen(grant?.principal)).toBe(true);
    expect(takeUpgrade(input, response)).toBeUndefined();
  });

  it.each([
    ["missing origin", 403],
    ["foreign origin", 403],
    ["null", 403],
    ["rewritten origin", 403],
    ["denied", 403],
    ["expired", 401],
    ["empty subject", 401],
    ["invalid expiration", 401],
    ["replacement", 204],
    ["clone", 204],
    ["forged header", 204],
    ["HEAD", 426],
    ["missing connection", 426],
    ["missing upgrade", 426],
    ["wrong path", 426],
  ] as const)(
    "requires an authorized HTTP decision for %s",
    async (scenario, status) => {
      let upgrades = 0;
      let accepted = 0;
      class Handshake extends UpgradeHandshake {
        async accept(): Promise<SessionGrant> {
          accepted++;
          if (scenario === "expired")
            return { principal, expiresAtMs: Date.now() };
          if (scenario === "empty subject")
            return { principal: { ...principal, subject: "" }, expiresAtMs };
          return {
            principal,
            expiresAtMs:
              scenario === "invalid expiration" ? Infinity : expiresAtMs,
          };
        }
      }
      class Check extends Guard {
        allows() {
          return scenario !== "denied";
        }
      }
      class Intercept extends Middleware {
        async handle(ctx: HttpContext, next: Next) {
          if (scenario === "forged header")
            return new Response(null, {
              status: 204,
              headers: { "x-upgrade-accepted": "true" },
            });
          if (scenario === "rewritten origin")
            ctx.headers.set("origin", origin);
          const response = await next.run();
          if (scenario === "replacement")
            return new Response(null, { status: 204 });
          if (scenario === "clone") return response.clone();
          return response;
        }
      }
      class Protected extends Application {
        override readonly middleware = [Intercept];
        override readonly guards = [Check];
      }
      const dispatch = await pipeline(new Protected(), {
        ...options,
        handshake: Handshake,
      });
      let input = request();
      if (scenario === "missing origin") input.headers.delete("origin");
      if (scenario === "foreign origin" || scenario === "rewritten origin")
        input.headers.set("origin", "https://evil.example");
      if (scenario === "null") input.headers.set("origin", "null");
      if (scenario === "HEAD") input = new Request(input, { method: "HEAD" });
      if (scenario === "missing connection") input.headers.delete("connection");
      if (scenario === "missing upgrade") input.headers.delete("upgrade");
      if (scenario === "wrong path")
        input = new Request(input.url + "/", input);
      const { response, grant } = await dispatch(input);
      if (grant) upgrades++;
      expect(upgrades).toBe(0);
      expect(response.status).toBe(status);
      expect(accepted).toBe(
        status === 401 || scenario === "replacement" || scenario === "clone"
          ? 1
          : 0,
      );
    },
  );

  it("allows missing origin only by opt-in and still authenticates", async () => {
    const dispatch = await pipeline(new App(), {
      ...options,
      allowMissingOrigin: true,
    });
    const input = request();
    input.headers.delete("origin");
    expect((await dispatch(input)).grant).toEqual({ principal, expiresAtMs });
    input.headers.set("origin", "null");
    expect((await dispatch(input)).grant).toBeUndefined();
  });

  it("also enforces the application CORS policy", async () => {
    const dispatch = await pipeline(new App(), options, []);
    const { grant, response } = await dispatch(request());
    expect(grant).toBeUndefined();
    expect(response.status).toBe(403);
  });

  it("cannot reuse a response across dispatches, even for the same Request", async () => {
    let previous: Response | undefined;
    class Replay extends Middleware {
      async handle(_ctx: HttpContext, next: Next) {
        if (previous) return previous;
        previous = await next.run();
        return new Response(null, { status: 403 });
      }
    }
    class Cached extends Application {
      override readonly middleware = [Replay];
    }
    const dispatch = await pipeline(new Cached());
    const input = request();
    expect((await dispatch(input)).response.status).toBe(403);
    for (const next of [request(), input]) {
      const { response, grant } = await dispatch(next);
      expect(response.status).toBe(204);
      expect(grant).toBeUndefined();
    }
  });

  it.each(["replaces the response", "throws"] as const)(
    "cannot restore a saved decision after inner middleware %s",
    async (rejection) => {
      let saved: Response | undefined;
      class Reject extends Middleware {
        async handle(_ctx: HttpContext, next: Next) {
          saved = await next.run();
          if (rejection === "throws") throw new Error("Rejected");
          return new Response(null, { status: 403 });
        }
      }
      class Restore extends Middleware {
        async handle(_ctx: HttpContext, next: Next) {
          await next.run().catch(() => undefined);
          return saved!;
        }
      }
      class Protected extends Application {
        override readonly middleware = [Restore, Reject];
      }
      const dispatch = await pipeline(new Protected());
      const { response, grant } = await dispatch(request());
      expect(response.status).toBe(204);
      expect(grant).toBeUndefined();
    },
  );

  it("isolates overlapping dispatches even when the first request was not an upgrade", async () => {
    const input = request();
    input.headers.delete("upgrade");
    const pending = Promise.withResolvers<Response>();
    const first = dispatchUpgrade(input, () => pending.promise);
    input.headers.set("upgrade", "websocket");
    try {
      const dispatch = await pipeline();
      await expect(dispatch(input)).rejects.toThrow(/dispatch/);
    } finally {
      pending.resolve(new Response());
      await first;
    }
  });

  it("revokes a decision if a middleware throws and the error formatter returns the saved response", async () => {
    let previous: Response | undefined;
    class Fail extends Middleware {
      async handle(_ctx: HttpContext, next: Next): Promise<Response> {
        previous = await next.run();
        throw new Error("Rejected by middleware");
      }
    }
    class Rejected extends Application {
      override readonly middleware = [Fail];
    }
    const dispatch = await pipeline(
      new Rejected(),
      options,
      [origin],
      () => previous!,
    );
    const { response, grant } = await dispatch(request());
    expect(response.status).toBe(204);
    expect(grant).toBeUndefined();
  });

  it("snapshots and validates upgrade options during registry compilation", () => {
    const source = { ...options, origins: [origin], allowMissingOrigin: false };
    const registry = compileTransports([definition(source)], new HttpRouter());
    source.origins[0] = "https://evil.example";
    source.allowMissingOrigin = true;
    const endpoint = registry.definitions[0]!.endpoint;
    if (endpoint.kind !== "http") throw new Error("Missing endpoint");
    expect(endpoint.upgrade).toEqual({ ...options, allowMissingOrigin: false });
    expect(Object.isFrozen(endpoint.upgrade)).toBe(true);
    expect(Object.isFrozen(endpoint.upgrade?.origins)).toBe(true);
    for (const invalid of [
      { origins: ["*"] },
      { origins: ["null"] },
      { origins: ["https://*.example"] },
      { origins: [origin + "/path"] },
      { origins: ["https://user@shop.example"] },
      { origins: "bad" },
      { allowMissingOrigin: 1 },
      { handshake: class {} },
    ]) {
      expect(() =>
        compileTransports(
          [definition({ ...options, ...invalid } as UpgradeOptions)],
          new HttpRouter(),
        ),
      ).toThrow();
    }
  });
});
