---
title: "Performance measurements"
description: "Reproduce load checks and interpret the published pilot measurements."
---

## One JSON route on Bun

On December 18, 2026, we measured the same `GET /users/:id` route before and after optimizing Stele Core. Stele delivered **2.59 times its earlier median throughput**. Its gap to Hono narrowed from 67.5% to 16.5% of Hono’s throughput. In this test, optimized Stele handled 22.6% more requests per second than NestJS with Express.

| Server | Requests/s before → after | p95 before → after |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 41,691 → 108,137 | 0.650 → 0.229 ms |
| Hono 5.0.3 | 128,103 → 129,538 | 0.173 → 0.157 ms |
| NestJS 12.7.3 with Express | 89,057 → 88,193 | 0.288 → 0.291 ms |

Stele hands its own serialized JSON directly to Bun when no middleware has access to the response. Internal request timing for those results ends at handoff. The benchmark client still measures latency through the last byte of the body. Native responses, streams and responses accessible to middleware retain their existing tracking.

### Reading the results

Each column reports the median of three trials per server in each campaign, rotating the server order. Each server ran alone on Bun 1.4.2 with a separate client process on the same Apple M5 Pro, macOS ARM64. The 16 clients sent 8,000 warmup requests and 192,000 measured requests per trial. All 3,456,000 measured responses passed status, media type and body checks.

Both campaigns used the same Hono and NestJS code. The HTTP stacks and default processing differ. This route has no database, TLS or application validation. In a separate load test of the same candidate, Atelier (SQLite) and Vigie (Redis) each completed 29,750 requests with zero failures or drops, including a five-second burst at 2,400 requests/s. The burst does not establish a sustained rate.

The benchmark ran from source. The corresponding core archive weighed 45,294 bytes. After the README update, the candidate archive was **44,366 compressed bytes**. This excludes dependencies and says nothing about runtime memory. The [report and raw measurements](https://github.com/progchris2/stele/blob/develop/benchmarks/http/pipeline-1.1.0.md) identify both revisions. For each one, start at the repository root on a quiet machine.

```bash
bun install --frozen-lockfile
cd benchmarks/http
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run compare > comparison.json
```

## What was measured

The [December 17, 2026 report](https://github.com/progchris2/stele/blob/core-v1.0.1/docs/charge-pilotes-1.0.0.md) covers the **1.0.0 pilots**. Both processes ran together for ten minutes at 150 business requests per second each, after the load steps. These are local results with synthetic data. They do not predict capacity on your hardware.

| Ten-minute window | Atelier | Vigie |
| --- | ---: | ---: |
| Validated requests | 90,000 | 90,000 |
| Median | 2.9 ms | 3.3 ms |
| p95 | 5.1 ms | 5.6 ms |
| p99 | 6.3 ms | 6.9 ms |

The 2,400 requests/s peak was not consistently reproducible with immediate drops at the load generator. Compare offered, completed, dropped and failed requests alongside latency. A bounded queue changes the interpretation.

## Run a comparable check

From a repository checkout, follow the [Docker and OrbStack setup](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md). Use the same architecture, VM limits, disk and installed versions for each series.

```bash
bun install --frozen-lockfile
bun run benchmark:load --runs=1
bun run benchmark:report
```

The release PR runs a shorter check with a peak of 400 requests/s per pilot. Use `benchmark:stress` for higher steps and `benchmark:soak` for a sustained run. Confirm storage invariants and recovery before drawing conclusions from throughput.
