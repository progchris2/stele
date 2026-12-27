---
title: "Versions and limits"
description: "Check version compatibility, request limits, streaming behavior and supported transports."
---

## Choose a version

| npm package | Used in this guide for |
| --- | --- |
| [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) | HTTP server, injection and [API reference](../api/) |
| [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0) | [`stele` command](../cli/) included with Core |
| [stele-migrations 0.1.0](https://www.npmjs.com/package/stele-migrations/v/0.1.0) | Migration simulation and history |
| [stele-scheduler 0.1.0](https://www.npmjs.com/package/stele-scheduler/v/0.1.0) | Scheduled archive cleanup |
| [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1) | Optional rendering with [Twig, Inertia and Web Components](../view/) |
| [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) | [Generating](../cli/) API and web projects |
| [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0) | [SQL queries and transactions](../persistence/) |
| [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) | [Entities and migrations](../persistence/) |
| [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0) | [Collections and document repositories](../persistence/) |

Each package has an independent version and requires separate approval on npm. Check the latest versions in the registry before [upgrading](../migration/).

```bash
npm view stele-core version
npm view @progchris/stele-cli version
npm view stele-migrations version
npm view stele-scheduler version
npm view stele-view version
npm view create-stele version
npm view stele-database version
npm view stele-orm version
npm view stele-mongodb version
```

| Change | Policy |
| --- | --- |
| Patch | Compatible fixes within a minor line |
| Minor | Compatible API additions within the current major version |
| Major | Breaking changes to the documented contract. Review the migration guide first. |

The public contract covers root exports, documented package subpaths, documented behavior and CLI options. Internal file paths and verification scripts may change. The hexagonal template requires `stele-core@^1.2.0` with or without persistence. Other templates use `stele-core@^1.0.1` by default or `stele-core@^1.1.1` with persistence. Web templates add `stele-view@^1.0.0`, so a new install may select a later 1.x version. Commit the lockfile and use `bun install --frozen-lockfile` for repeatable builds.

## Check the fit before building

| Need | Current behavior |
| --- | --- |
| HTTP request bodies | A route defaults to 16 KiB or the server limit if lower. To accept more, configure [both limits](../configuration/). Oversized buffered requests can be rejected before the controller runs. |
| File uploads | By default the server buffers the body. For streaming, set `transport.bufferRequestBody` to `false` and use `ctx.streamBody()`. The built-in validator expects JSON. Use a dedicated parser for multipart bodies. |
| Streaming responses | Return a Web `Response` and observe both `ctx.signal` and `ctx.draining`. Declare every producer with `ctx.track(response, promise)`. The framework cannot detect hidden work. Vigie demonstrates server-sent events. |
| WebSockets | The public HTTP router has no WebSocket upgrade or message API. Use a separate endpoint for bidirectional connections. |
| Multiple instances | Default quotas belong to a process. Use a [shared counter](../configuration/) and test via a listening port. |
| API contracts | Declare `docs.responseSchema` and `securitySchemes` explicitly in [OpenAPI](../openapi/). Optional paths expand into at most 32 variants. |
| Testing | In-memory tests cover application logic. Use a listener for socket cancellation, transport limits, quotas and metrics. |

See [routing](../routing/), [lifecycle](../deployment/) and the [changelog](../changelog/) for operational details.
