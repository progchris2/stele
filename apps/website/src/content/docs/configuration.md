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

## Environment variables

| Name | Behavior |
| --- | --- |
| `HOST`, `PORT` | Listener address and port. `listen(0)` selects an available port |
| `MAX_REQUEST_BODY_BYTES` | Integer from 1 to 16,384 bytes |
| `CORS_ALLOWED_ORIGINS` | Explicit browser origins, including scheme and port |
| `CORS_ALLOW_CREDENTIALS` | Enable credentials only for known origins |
| `METRICS_PORT` | 0 disables the dedicated listener. A positive port binds to loopback |
| `NODE_ENV` | `production` selects filtered structured logs |

Passing `security` replaces the environment-derived policy. List the origins of browser clients, including the origin of a site submitting a POST. Use `getOrThrow` for required values, `getNumber` or `getBoolean` for typed settings. The caller owns an explicitly supplied configuration instance.

## Control request volume

The example allows 100 requests per client per 60 seconds. Local counters belong to one process. For shared limits implement `QuotaStore.consume(client, rule)` atomically and pass the class as `rateLimit.store`. Return zero to admit or a positive delay in milliseconds. List only controlled proxy IPs in `trustedProxies`. Exempted health checks still need protection at the edge.
