---
title: "Performance measurements"
description: "Reproduce load checks and interpret the published pilot measurements."
---

## One JSON route on Bun

On December 18, 2026, three servers handled the same `GET /users/:id` request and returned the same JSON. Each ran alone on Bun 1.4.2 on an Apple M5 Pro, macOS ARM64. The client ran in a separate process on the same host. Each server took the first, second and third positions once.

| Server | Median requests/s | Median of run p95 values |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 40,171 | 0.740 ms |
| Hono 5.0.3 | 132,394 | 0.150 ms |
| NestJS 12.7.3 with Express | 80,866 | 0.375 ms |

Each of the nine runs warmed up with 8,000 requests, then sent 192,000 requests with 16 concurrent clients. All 1,728,000 measured responses passed status, media type and body checks. Stele had the lowest throughput here. The servers use different HTTP stacks and default processing. This route has no database, TLS or application validation. The results describe this particular test.

The local Stele Core candidate archive was **44,336 compressed bytes**. This excludes dependencies and says nothing about runtime memory. See the [benchmark source and raw samples](https://github.com/progchris2/stele/tree/develop/benchmarks/http) to repeat the run. From the repository root, use a quiet machine and run these commands.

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
