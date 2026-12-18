# stele-core 1.1.0

A class-based TypeScript HTTP framework for Bun. Routes select controller methods. Services use explicit constructor injection without decorators.

[Quickstart](#quickstart) · [Injection](#injection) · [HTTP](#http) · [Testing](#in-memory-tests) · [OpenAPI](#openapi) · [Operations](#operations) · [Lifecycle](#lifecycle)

## Quickstart

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.0.1 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

The published packages are [create-stele 1.0.1](https://www.npmjs.com/package/create-stele/v/1.0.1) and [stele-core 1.0.1](https://www.npmjs.com/package/stele-core/v/1.0.1). The generator uses `^1.0.1` for the core. To reproduce this edition exactly, run `bun add --exact stele-core@1.0.1` in the generated project and commit `bun.lock`.

This README describes the 1.1.0 core candidate. The public [English](https://progchris2.github.io/stele/) and [French](https://progchris2.github.io/stele/fr/) guides use 1.0.1. To try the candidate, follow the [migration guide](https://github.com/progchris2/stele/blob/develop/docs/migration-1.0.md) in a separate project.

### First application

Save as `users.ts` in the generated project. Run `bun users.ts` with the previous server stopped. A request to `GET /users/42` returns `{"id":"42"}`. This example runs on both 1.0.1 and the 1.1.0 candidate.

```ts
import {
  Application, Controller, type HttpContext, Module, RouteGroup, type Router, Service,
} from "stele-core";

class UserService extends Service {
  find(id: string) {
    return { id };
  }
}

class UserController extends Controller {
  static readonly inject = [UserService] as const;

  constructor(private readonly users: UserService) {
    super();
  }

  findById(context: HttpContext<"/:id">) {
    return this.users.find(context.params.id);
  }
}

class UserRoutes extends RouteGroup {
  override readonly prefix = "/users";

  register(router: Router) {
    router.get("/:id", UserController, "findById");
  }
}

class UserModule extends Module {
  override readonly groups = [UserRoutes];
}

class App extends Application {
  override readonly modules = [UserModule];
}

const app = new App();
await app.listen();
```

For a small API, put `override readonly groups = [UserRoutes]` on the application directly.

## Injection

Declare service classes in constructor order. In 1.1.0, import `type Inject` from `stele-core` to check the declaration itself with `static readonly inject = [UserService] as const satisfies Inject<typeof UserController>;`. A service can depend on other services. List a service under `services` to start it even without a consumer. Keep constructors free of network and disk I/O. Inject `ConfigService` for application settings. The caller owns an explicitly supplied configuration instance.

| Check | What it catches |
| --- | --- |
| Strict TypeScript in 1.1.0 | At route registration, checks concrete tuples for the controller, nested services, route middleware, guards and validators. Missing, excess and incompatible entries fail. Optional parameters and compatible subclasses work. |
| `satisfies Inject<typeof MyClass>` in 1.1.0 | Checks the declaration, including components registered outside routes. Keep `as const` on multi-service tuples. |
| `app.start()` | Detects cycles, invalid classes and insufficient arguments for the runtime constructor arity. The candidate also rejects sparse lists. |
| A request test | Exercises the actual service methods and catches business mistakes that structurally identical types can hide. |

**Common mistakes.** In 1.0.1, reversing two valid services can pass both compilation and startup. Bun executes TypeScript without checking the tuple. Run `bun run typecheck` and avoid widening a class to `Component<T>` or casting through `any`. A missing required service can produce `UserController: declare constructor dependencies in static inject` at startup.

Stele shares one instance of each resolved component for the lifetime of a run. Put the current user or other request data in `ctx.state`. Storing them on a controller field can mix concurrent requests.

## HTTP

Register `get`, `post`, `put`, `patch`, `delete`, `head` or `options` inside `RouteGroup.register`. Registration closes when the group returns. Use prototype methods. A path has at most 128 segments. Parameter names start with an ASCII letter or underscore, then accept letters, digits, hyphens and underscores.

| Context | Use |
| --- | --- |
| `HttpContext<"/:id/:tab?/*rest">` | Use the group-relative pattern. The tab is optional and the final wildcard captures the suffix. |
| `ctx.params`, `ctx.query`, `ctx.pathname` | `/users/John%20Doe` gives `ctx.params.id === "John%20Doe"`. Decode once, handle malformed escapes and validate. Use `query.getAll()` for repeated keys. |
| `ctx.request`, `ctx.method`, `ctx.headers` | Access the Web request and metadata. |
| `ctx.requestId`, `ctx.state`, `ctx.validated` | Correlate a response, share request-local state and read transformed inputs. |
| `ctx.signal`, `ctx.draining` | Observe cancellation and cooperative shutdown. Use `ctx.track(response, producer)` for every asynchronous stream producer. |

Actions return JSON, text, a Web response or a promise of one. Returning `undefined` sends 204. A GET can serve HEAD without the body.

### Middleware and guards

```ts
import { Guard, type HttpContext, Middleware, type Next } from "stele-core";

class RequireJson extends Guard {
  allows(ctx: HttpContext) {
    return ctx.headers.get("accept") === "application/json";
  }
}

class Correlation extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("x-correlation-id", ctx.requestId);
    return response;
  }
}
```

Pass `{ middleware: [Correlation], guards: [RequireJson] }` as route options. Middleware enters in application, module, group and route order. Guards follow in that order, then validation and the action. Built-in health endpoints bypass these business checks.

Call `next.run()` at most once or return a response immediately. Middleware resumes in reverse order. A repeated call throws. An uncaught ordinary error produces a generic 500. A guard returning `false` gives 403. Throw `HttpException.unauthorized()` for 401 and the default Bearer challenge. See [middleware examples](https://progchris2.github.io/stele/middleware/).

### Validation

Extend `Validator` and provide Standard Schema V1 entries for `body`, `params`, `query` or `headers`. Pass the validator class in the route options. The second type argument in `HttpContext<"/messages", MessageInput>` describes the transformed input. Only a body schema consumes JSON. Read `ctx.validated.body` afterwards.

Set `override readonly bodyRequired = true` to reject a missing body with 400 and publish `requestBody.required`. JSON `null` still goes through the schema. See the [complete Zod example and error response](https://progchris2.github.io/stele/validation/).

### HTTP errors

Throw a public problem from an action. Clients receive `application/problem+json`. Keep sensitive details out of messages.

```ts
import { HttpException } from "stele-core";

throw new HttpException({
  status: 404,
  type: "https://example.com/problems/account-not-found",
  title: "Account not found",
  detail: "No account exists for this identifier.",
  code: "ACCOUNT_NOT_FOUND",
});
```

### In-memory tests

```ts
import { Application, Controller, type HttpContext, RouteGroup, type Router } from "stele-core";

class HelloController extends Controller {
  greet(ctx: HttpContext<"/:name">) {
    return { message: "Hello, " + ctx.params.name + "!" };
  }
}

class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name", HelloController, "greet");
  }
}

class App extends Application {
  override readonly groups = [HelloRoutes];
}

const app = new App();
await app.start();
try {
  const response = await app.fetch(new Request("http://local/hello/Stele"));
  const body = await response.json() as { message: string };
  if (body.message !== "Hello, Stele!") throw new Error("Unexpected response");
} finally {
  await app.stop();
}
```

Use `new App({ overrides: [new ServiceOverride(UserService, FakeUsers)] })` with a subclass for isolated tests. Both tokens resolve to the same instance per run. Use one override per service. Use `listen(0)` and `app.port` to exercise transport, quotas and metrics. Stop the application before changing modes.

## OpenAPI

Use `const catalog = await app.inspect()` and `catalog.openApi({ title: "Users", version: "1.0.0" })`. Inspection uses the active catalog or constructs and registers components without starting services on a stopped app. List handlers with `catalog.routes`. Add summaries, tags and status descriptions in `docs` on each route.

[OpenAPI 3.1.1 export](https://progchris2.github.io/stele/openapi/) expands optional paths into up to 32 variants. Wildcards produce an empty variant and one with `x-stele-wildcard`. Ambiguous patterns fail. Standard JSON Schema input converters target `draft-2020-12`. Resolve references first. Without a converter, `x-stele-validation` identifies validated inputs. Document auth and response shapes explicitly. The framework never exposes the contract automatically.

## Operations

| Option | Environment | Default | Values |
| --- | --- | --- | --- |
| `listen(port)` | `PORT` | 4444 | 0–65535, 0 selects a free port |
| — | `HOST` | `127.0.0.1` | Bind address |
| — | `MAX_REQUEST_BODY_BYTES` | 16384 | 1–16384 bytes on the network |
| — | `METRICS_PORT` | 0 | 0 disables, 1–65535 on loopback |
| `health` | — | `true` | Boolean, enables both health routes |
| `probeBudgetMs` | — | 750 | 1–2147483647 ms per probe |
| `probeCacheMs` | — | 250 | 0–2147483647 ms |
| `startupTimeoutMs` | — | 30000 | 1–2147483647 ms |
| `shutdownTimeoutMs` | — | 10000 | 1–2147483647 ms per phase |
| `rateLimit` | — | — | Off unless `limit` and `windowMs` are positive safe integers |
| `rateLimit.maxClients` | — | 10000 | Positive safe integer, local store only |
| `rateLimit.excludeHealth` | — | `false` | Boolean, built-in GET probes only |
| `rateLimit.trustedProxies` | — | `[]` | Literal IP addresses |
| `security.allowedOrigins` | `CORS_ALLOWED_ORIGINS` | `[]` | Comma-separated HTTP(S) origins or `*` alone |
| `security.credentials` | `CORS_ALLOW_CREDENTIALS` | `false` | Boolean, requires explicit origins for credentialed CORS |
| `security.allowedMethods` | `CORS_ALLOWED_METHODS` | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` | Comma-separated methods |
| `security.allowedHeaders` | `CORS_ALLOWED_HEADERS` | `Content-Type, Authorization, X-Request-ID` | Comma-separated header names |
| `security.contentSecurityPolicy` | `HTTP_CONTENT_SECURITY_POLICY` | `default-src 'none'; frame-ancestors 'none'` | Nonempty printable ASCII |
| `security.permissionsPolicy` | `HTTP_PERMISSIONS_POLICY` | `camera=(), microphone=(), geolocation=()` | Nonempty printable ASCII |
| `security.strictTransportSecurity` | `HTTP_STRICT_TRANSPORT_SECURITY` | `false` | Omit to disable, otherwise supply an HSTS policy |
| — | `NODE_ENV` | `development` | `production` enables filtered structured logs |
| — | `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Supplying `security` replaces the environment policy. Keep credentials and personal information out of logs. Read `app.metrics` or use the loopback metrics listener. In 1.1.0, internal timing for private JSON and 204 results ends at handoff to Bun. Use client timings for complete delivery.

By default counters live in one process. A shared `QuotaStore.consume(client, rule)` must atomically return zero or a retry delay in milliseconds. Use only controlled proxy addresses. Exemptions cover only GET on the built-in health paths. Protect those paths at the edge. See [configuration and quotas](https://progchris2.github.io/stele/configuration/).

## Lifecycle

1. Inspect or start the application. Start services after their dependencies. Release partial acquisitions on failure.
2. Use `start()` in memory or `listen()` for HTTP. Check `/health/live` and `/health/ready`. Readiness combines `acceptsTraffic()` with the registered `Probe.check()` results.
3. Await `stop()` to withdraw readiness, signal draining and wait for requests, producers and probes. Each applicable phase has its own deadline.
4. Services stop in reverse order with a separate cleanup budget. If shutdown fails and `hasPendingWork()` remains true, wait for the work to settle and retry `stop()` before restarting. A timeout cannot stop code that ignores cancellation. Use a supervisor for work that never settles.
