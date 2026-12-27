---
title: "Configuration and quotas"
description: "Set the listening address, allowed origins, request limits and service configuration."
---

The default listener uses `127.0.0.1:4444`. Explicitly set the host for a container. A `ConfigService` reads its source at construction. Inject it like a service or pass an instance to the application for repeatable tests.

```ts
import { Application, ConfigService } from "stele-core";

class Api extends Application {}

const config = new ConfigService({ PORT: "4500", HOST: "127.0.0.1" });
const app = new Api({
  config,
  security: { allowedOrigins: ["https://client.example"] },
  rateLimit: { limit: 100, windowMs: 60_000, excludeHealth: true },
});
console.log(config.getNumber("PORT"), (await app.inspect()).routes.length);
```

## Options and environment variables

Options and defaults for Stele Core 1.2.0.

| Option | Environment | Default | Values |
| --- | --- | --- | --- |
| `listen(port)` | `PORT` | 4444 | 0–65535, 0 selects a free port |
| — | `HOST` | `127.0.0.1` | Bind address |
| `transport.maxRequestBodyBytes` | `MAX_REQUEST_BODY_BYTES` | 16384 | Positive safe integer bytes on the network |
| `transport.bodyTimeoutMs` | — | 5000 | Positive safe integer ms when buffering request bodies |
| `transport.idleTimeoutSeconds` | — | 10 | 0–255 s for Bun.serve and request sockets |
| `transport.bufferRequestBody` | — | `true` | Boolean; `false` streams bodies directly to handlers |
| `transport.tls` | — | — | TLS options forwarded to `Bun.serve` |
| `formatError` | — | — | `(problem, headers) => Response`; defaults to `application/problem+json` |
| `onError` | — | — | `(error, requestId)` for unexpected errors, excluding `HttpException` |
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
| `security.cors` | — | `true` | Boolean; `false` disables built-in CORS checks, preflight and `Access-Control-*` rewriting |
| `security.rejectDisallowedOrigins` | — | `true` | Boolean; `false` omits `Access-Control-Allow-Origin` instead of returning `403` |
| `security.allowedOrigins` | `CORS_ALLOWED_ORIGINS` | `[]` | Comma-separated HTTP(S) origins or `*` alone |
| `security.credentials` | `CORS_ALLOW_CREDENTIALS` | `false` | Boolean, requires explicit origins for credentialed CORS |
| `security.allowedMethods` | `CORS_ALLOWED_METHODS` | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` | Comma-separated methods |
| `security.allowedHeaders` | `CORS_ALLOWED_HEADERS` | `Content-Type, Authorization, X-Request-ID` | Comma-separated header names |
| `security.contentSecurityPolicy` | `HTTP_CONTENT_SECURITY_POLICY` | `default-src 'none'; frame-ancestors 'none'` | Nonempty printable ASCII |
| `security.permissionsPolicy` | `HTTP_PERMISSIONS_POLICY` | `camera=(), microphone=(), geolocation=()` | Nonempty printable ASCII |
| `security.strictTransportSecurity` | `HTTP_STRICT_TRANSPORT_SECURITY` | `false` | Omit to disable, otherwise supply an HSTS policy |
| — | `NODE_ENV` | `development` | `production` enables filtered structured logs |
| — | `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Passing `security` replaces the environment-derived policy. List the origins of browser clients, including the origin of a site submitting a POST. Use `getOrThrow` for required values, `getNumber` or `getBoolean` for typed settings. The caller owns an explicitly supplied configuration instance.

## Allow a larger request on one route

To accept 128 KiB on `POST /imports`, pass `transport: { maxRequestBodyBytes: 131072 }` to the application and `{ maxBodyBytes: 131072 }` as the fourth argument of `router.post`. Other routes keep their 16 KiB default. If the server sets a lower ceiling, that ceiling also applies to those routes.

To read incrementally, set `transport.bufferRequestBody` to `false` and consume `ctx.streamBody()` in the controller. Calling `ctx.streamBody(8192)` limits the read to at most 8 KiB. It can only lower the route limit.

## Control request volume

The example allows 100 requests per client per 60 seconds. Local counters belong to one process. For shared limits implement `QuotaStore.consume(client, rule)` atomically and pass the class as `rateLimit.store`. Return zero to admit or a positive delay in milliseconds. List only controlled proxy IPs in `trustedProxies`. Exempted health checks still need protection at the edge.

## Share a Redis counter

Set `REDIS_URL` to an isolated test Redis instance. Save this example as `books.ts` and append `await new BooksApi().listen();`. Run two processes on different ports with the same Redis database. From one client, send a GET to `/health/live` on each port. A third call within 60 seconds returns 429 with `Retry-After` in seconds. This small limit includes the health checks for demonstration.

The script increments the counter and sets its expiry in a single Redis operation. Use a distinct key prefix for each application and environment. Redis must allow the script and its commands. A store error during admission returns 503. Check quotas through a socket because `app.fetch()` bypasses transport limits.

```ts
import { RedisClient } from "bun";
import { Application, ConfigService, QuotaStore, type RateLimitRule } from "stele-core";

class SharedQuota extends QuotaStore {
  static readonly inject = [ConfigService] as const;
  private redis?: RedisClient;

  constructor(private readonly config: ConfigService) {
    super();
  }

  override async start() {
    this.redis = new RedisClient(this.config.getOrThrow("REDIS_URL"));
    await this.redis.connect();
  }

  override async stop() {
    this.redis?.close();
  }

  async consume(client: string, rule: RateLimitRule) {
    if (!this.redis) throw new Error("Quota store unavailable");
    const key = ["books", rule.limit, rule.windowMs, client].join(":");
    const result = await this.redis.send("EVAL", [
      `local count = redis.call('INCR', KEYS[1])
       if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
       if count <= tonumber(ARGV[2]) then return 0 end
       return math.max(1, redis.call('PTTL', KEYS[1]))`,
      "1", key, String(rule.windowMs), String(rule.limit),
    ]);
    if (typeof result !== "number" || result < 0) throw new Error("Invalid quota");
    return result;
  }
}

class BooksApi extends Application {
  constructor() {
    super({ rateLimit: { limit: 2, windowMs: 60_000, store: SharedQuota } });
  }
}
```
