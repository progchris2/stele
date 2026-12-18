---
title: "Performance measurements"
description: "Reproduce load checks and interpret the published pilot measurements."
---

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
