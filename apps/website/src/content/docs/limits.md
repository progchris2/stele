---
title: "Versions and limits"
description: "Check version compatibility, request limits, streaming behavior and supported transports."
---

## Choose a version

The examples and [API reference](../api/) use the published **stele-core 1.0.1**. The [1.1.0 candidate](../migration/) adds TypeScript injection checks and optimizes HTTP processing. The [benchmark](../benchmarks/) identifies which code was measured.

The CLI and core release independently. A GitHub release identifies an archive. Each package needs separate approval on npm. Check the registry before upgrading.

```bash
npm view stele-core version
npm view create-stele version
```

| Change | Policy |
| --- | --- |
| Patch | Compatible fixes within a minor line |
| Minor | Compatible API additions within the current major version |
| Major | Breaking changes to the documented contract. Review the migration guide first. |

The supported contract covers root exports, documented behavior and CLI options. Internal file paths and verification scripts may change. The generator accepts `stele-core@^1.0.1`, so a new install may select a later 1.x version. Commit the lockfile and use `bun install --frozen-lockfile` for repeatable builds.

## Check the fit before building

| Need | Current behavior |
| --- | --- |
| HTTP request bodies | Configure the listener between 1 and 16,384 bytes. The default and ceiling are 16 KiB. Oversized requests can be rejected at the transport before a controller runs. |
| File uploads | The server buffers admitted bodies. The built-in body validator expects JSON. There is no large multipart upload pipeline. Use a separate upload service and send an object reference to Stele. |
| Streaming responses | Return a Web `Response` and observe both `ctx.signal` and `ctx.draining`. Declare every producer with `ctx.track(response, promise)`. The framework cannot detect hidden work. Vigie demonstrates server-sent events. |
| WebSockets | The public HTTP router has no WebSocket upgrade or message API. Use a separate endpoint for bidirectional connections. |
| Multiple instances | Default quotas belong to a process. Use a [shared counter](../configuration/) and test via a listening port. |
| API contracts | [OpenAPI](../openapi/) does not infer authentication or response schemas. Optional paths expand into at most 32 variants. |
| Testing | In-memory tests cover application logic. Use a listener for socket cancellation, transport limits, quotas and metrics. |

See [routing](../routing/), [lifecycle](../deployment/) and the [changelog](../changelog/) for operational details.
