# HTTP comparison on Bun

This independent local benchmark sends `GET /users/:id` to Stele Core, Hono and NestJS with the Express adapter. It checks every status, JSON media type and response body. All three applications answer the same request, for example `{"id":"42"}`. Each uses its own HTTP stack with its normal request processing. Only the NestJS fixture uses decorators. The benchmark has its own manifest and lockfile, outside the workspaces and the published packages.

## Latest comparison

See [the 1.1.0 HTTP optimization report](pipeline-1.1.0.md) for paired measurements, the two source revisions, CPU samples and scope. The original measurements below remain available as a historical reference.

## Reproduce

Use the repository revision containing the [reference series](results-1.1.0.json), Bun 1.4.2 and a quiet host. Start from the root.

```sh
bun install --frozen-lockfile
cd benchmarks/http
bun install --frozen-lockfile --ignore-scripts
bun audit
bun run typecheck
bun verify.ts
bun run compare > comparison.json
```

The runner starts one child server per trial, listening on an ephemeral loopback port. A separate Bun process sends requests with 16 clients. Each client waits for the full body before starting the next request. There is no external target setting. The runner stops each child and fails the run on invalid responses or timeouts. Progress goes to standard error. Compare the JSON on standard output and preserve the original measurements.

## Reference series of 18 December 2026

Apple M5 Pro, macOS ARM64, Bun 1.4.2. The harness imports the current Stele source from the checkout. The other versions come from the isolated lockfile. Three rounds rotate the initial framework so each runs in each position once. Each trial warms up with 8,000 requests and measures 192,000. All 1,728,000 measured responses passed.

| Server | Median requests/s | Median of trial p95 values |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 40,171 | 0.740 ms |
| Hono 5.0.3 | 132,394 | 0.150 ms |
| NestJS 12.7.3 with Express | 80,866 | 0.375 ms |

Latency covers fetch through body consumption. Throughput includes client-side verification. Percentiles use nearest rank. The table gives the median of three separately computed statistics per column. Logging is reduced or disabled. Server startup, TLS, a database, authentication and payload validation are outside this scenario. The slowest here was Stele. The results only describe these configurations on this machine. The client shares its CPU with the server and the sample is short. Use [the pilots](../../pilots/README.md) to investigate persistence, concurrency and longer load periods.

## Original archive size

At `a686974`, the local candidate archive from `bun run release:local` was 44,336 bytes, SHA-256 `f48d38021e31fec4ff11405121fa78546837e80621519fe9df01a57dcce5c300`. Reproduce the byte count at the repository root with `wc -c < dist/1.1.0/stele-core-1.1.0.tgz`. This is a compressed tarball without installed dependencies. Use the actual GitHub release digest for a publication review.
