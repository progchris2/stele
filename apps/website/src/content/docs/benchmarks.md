---
title: "Performance measurements"
description: "Reproduce load checks and interpret the published pilot measurements."
---

## JSON requests with Core 1.2.0

On December 27, 2026, we tested the [stele-core 1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0) archive on an Apple M5 Pro Mac running Bun 1.4.2. The compressed archive weighs 77,712 bytes excluding dependencies. Its SHA-256 checksum matches the published package.

| Request | Requests/s | p99 (ms) | CPU (µs/request) | Peak RSS (MiB) |
| --- | ---: | ---: | ---: | ---: |
| GET user | 102,393 | 0.560 | 10.1 | 70.0 |
| POST cart | 86,156 | 0.625 | 12.2 | 61.4 |
| POST cart + 12,000 bytes | 62,702 | 0.956 | 21.3 | 55.9 |
| POST cart + 1 MiB | 3,185 | 9.911 | 528.2 | 70.2 |

The GET returns a user ID. The POST checks three items and calculates a cart total. The two larger requests add a text field of the indicated size to the JSON and use strict UTF-8 validation. For the last scenario we raised [both body limits](../configuration/) to 1,200,000 bytes.

Each value is the median of 16 trials, or 14 for 1 MiB. Sixteen closed-loop clients ran in a separate process on the same machine over local HTTP. Each trial measured 80,000, 48,000, 24,000 or 1,024 requests respectively after warmup. Latency includes reading the entire response. CPU includes user and system time on the server. Peak RSS covers the whole server process including warmup.

Results depend on hardware and workload. The 1.1.0 campaign below used a different protocol. Comparing the tables cannot establish a speedup between versions.

## One JSON route on Bun

On December 18, 2026, we measured the same `GET /users/:id` route before and after optimizing Stele Core. Stele delivered **2.59 times its earlier median throughput**. Its gap to Hono narrowed from 67.5% to 16.5% of Hono’s throughput. In this test, optimized Stele handled 22.6% more requests per second than NestJS with Express.

| Server | Requests/s before → after | p95 before → after |
| --- | ---: | ---: |
| Stele Core 1.1.0 | 41,691 → 108,137 | 0.650 → 0.229 ms |
| Hono 5.0.3 | 128,103 → 129,538 | 0.173 → 0.157 ms |
| NestJS 12.7.3 with Express | 89,057 → 88,193 | 0.288 → 0.291 ms |

Stele hands its own serialized JSON directly to Bun when no middleware has access to the response. Internal request timing for those results ends at handoff. The benchmark client still measures latency through the last byte of the body. Native responses, streams and responses accessible to middleware retain their existing tracking.

### Reading the results

Each column reports the median of three trials per server in each campaign, rotating the server order. Each server ran alone on Bun 1.4.2 with a separate client process on the same Apple M5 Pro, macOS ARM64. The 16 clients sent 8,000 warmup requests and 192,000 measured requests per trial. All 3,456,000 measured responses passed status, media type and body checks.

Both campaigns used the same Hono and NestJS code. The HTTP stacks and default processing differ. This route has no database, TLS or application validation. In a separate load test of the same build, Atelier (SQLite) and Vigie (Redis) each completed 29,750 requests with zero failures or drops, including a five-second burst at 2,400 requests/s. The burst does not establish a sustained rate.

The benchmark ran from source. The corresponding core archive weighed 45,294 bytes. The **stele-core 1.1.1** archive weighed **44,365 compressed bytes**. Archive sizes exclude dependencies and do not measure runtime memory. The throughput table covers the 1.1.0 builds only. The [report and raw measurements](https://github.com/progchris2/stele/blob/develop/benchmarks/http/pipeline-1.1.0.md) identify both revisions. For each one, start at the repository root on a quiet machine.

```bash
bun install --frozen-lockfile
cd benchmarks/http
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run compare > comparison.json
```

## Atlas

Should a dashboard request all 5,000 summaries for a hotel? With [Atlas](../examples/#atlas), fetching one page of 50 reduced the average response size in mixed traffic from **146.4 kB to 36.7 kB**. Each mixed profile sends four requests for individual reports followed by one request for a list. A page comes from an in-memory index. An export rereads and verifies the entire index file. Both the smaller payload and the different read path affect the results.

| Profile | Clients | Requests/s | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Single report | 1 | 3,694 | 0.50 ms | 1.55 ms |
| Mixed with full export | 8 | 1,972 | 6.15 ms | 38.95 ms |
| Full export | 4 | 725 | 31.30 ms | 40.45 ms |
| Page of 25 | 4 | 14,226 | 0.50 ms | 1.10 ms |
| Page of 50 | 4 | 12,608 | 0.50 ms | 1.40 ms |
| Page of 100 | 4 | 10,389 | 0.60 ms | 1.45 ms |
| Mixed with a page of 50 | 8 | 4,366 | 3.20 ms | 37.30 ms |

Pagination helped typical requests more than the slowest ones. In mixed traffic p95 fell by 48% and p99 by 4%. Choose a page for a screen that displays 50 rows. For a download of every row, compare a single export with 100 consecutive page requests before deciding. This test measures one page at a time.

On December 18, 2026, Core 1.1.0 ran on Bun 1.4.2 under OrbStack on Linux ARM64. The server, client and file cache shared 1 vCPU and 240 MiB. The table shows medians across four runs of 4.5 seconds per profile using 10,000 synthetic reports. All 852,240 measured responses passed status and SHA-256 checks. A separate 60-second mixed run verified another 121,520 responses. Longer tests are needed to assess memory stability.

From the root of `develop` on Apple Silicon with OrbStack running, use these commands to repeat the two local tests. See the [report and raw data](https://github.com/progchris2/stele/blob/develop/docs/atlas-1.1.0.md) for limitations.

```bash
bun run benchmark:atlas --runs=4
bun run benchmark:atlas --soak=60
```

## Atelier and Vigie

The [December 17, 2026 report](https://github.com/progchris2/stele/blob/core-v1.0.1/docs/charge-pilotes-1.0.0.md) covers the **1.0.0 pilots**. Both processes ran together for ten minutes at 150 business requests per second each, after the load steps. These are local results with synthetic data. They do not predict capacity on your hardware.

| Ten-minute window | Atelier | Vigie |
| --- | ---: | ---: |
| Validated requests | 90,000 | 90,000 |
| Median | 2.9 ms | 3.3 ms |
| p95 | 5.1 ms | 5.6 ms |
| p99 | 6.3 ms | 6.9 ms |

The 2,400 requests/s peak was not consistently reproducible with immediate drops at the load generator. Compare offered, completed, dropped and failed requests alongside latency. A bounded queue changes the interpretation.

### Run a comparable check

From a repository checkout, follow the [Docker and OrbStack setup](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md). Use the same architecture, VM limits, disk and installed versions for each series.

```bash
bun install --frozen-lockfile
bun run benchmark:load --runs=1
bun run benchmark:report
```

The release PR checks Atelier and Vigie at up to 400 requests/s each. CI checks the Atlas API on a small dataset. The Atlas load test runs locally. Use `benchmark:stress` for higher steps and `benchmark:soak` for a sustained run. Confirm storage invariants and recovery before drawing conclusions from throughput.
