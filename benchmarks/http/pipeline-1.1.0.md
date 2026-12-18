# HTTP performance of the Stele Core 1.1.0 candidate

December 18, 2026 · Apple M5 Pro · macOS ARM64 · Bun 1.4.2

Stele handled **2.59 times as many requests per second** on a small JSON route after the changes. Median throughput rose 159.4% and the median of the client p95 latencies fell 64.8%. Stele's throughput was 16.5% below Hono and 22.6% above NestJS with Express in the second campaign.

| Server | Requests/s before → after | p95 before → after |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 41,691 → 108,137 | 0.650 → 0.229 ms |
| Hono 5.0.3 | 128,103 → 129,538 | 0.173 → 0.157 ms |
| NestJS 12.7.3 with Express | 89,057 → 88,193 | 0.288 → 0.291 ms |

Stele ranged from 39,475 to 42,221 requests/s before the change and from 106,740 to 108,386 after it. Its median trial p99 moved from 1.016 ms to 0.532 ms. The two unchanged controls also varied between runs. The gap to Hono uses Hono’s throughput as the denominator in each campaign.

## Reproduce the comparison

Follow the [setup instructions](README.md#reproduce) separately at each revision on a quiet machine. Keep each JSON output under a different name. The two runs use the same fixtures, lockfile, HTTP client and response assertions. The [original reference](results-1.1.0.json) predates both runs.

| Campaign | Revision | Raw trials |
| --- | --- | --- |
| Before | `a6869743826814f7a9026fcd16188b44d361c6f9` | [Baseline](results-1.1.0-before.json) |
| After | `2d2acff5136e09e27e0ed763d390f509f382843f` | [Optimized](results-1.1.0-after.json) |

Each campaign ran three trials per server, rotating the order. The client and server ran in separate processes on the same host. Sixteen clients each sent 500 warmup requests and 12,000 measured requests per trial. All 3,456,000 measured responses across both campaigns passed status, JSON media type and exact body checks. The client measured latency through body consumption. Throughput includes response verification. Each column uses the median of the three per-server statistics.

The scenario has one dynamic parameter, a small JSON response and reduced logging. The three stacks differ in default behavior. This comparison excludes TLS, business validation, authentication, storage and streaming. It cannot establish production capacity or a general ranking.

## Where the time went

Separate Bun CPU profiles sampled the Stele server every 300 µs for one trial each. Before the change the native `read` and `end` frames accounted for 43.0% and 21.5% of self samples. Stele was reading back serialized data through a reader and wrapping it in another stream. After the change those frames left the top ten. The largest remaining frame was `Request` at 18.7%. The server still propagates client disconnects and forced shutdown through the request signal. These short profiles guided the investigation. The comparative runs above ran without profiling.

- When Stele owns the JSON or 204 result, it applies the request ID and security headers in place and hands the response to Bun. Ownership is internal, request-specific and consumed once.
- Native responses and responses exposed to middleware keep their header isolation and producer tracking. Strings retain the previous transport behavior to preserve their media type. HEAD still suppresses the body.
- Fixed-length parameter routes skip recursive matching. Optional parameters and wildcards keep backtracking and route priority. The error handler only parses the path on failure. Metric labels are escaped at registration. Body admission constructs the final request with its combined cancellation signal.

For private serialized responses the active-request gauge and duration histogram end when the handler hands the bytes to Bun. Bun drains the sockets. For streams, completion still includes cancellation or end of stream and declared producer work. Use the client-side timings above for end-to-end comparisons.

The optimized archive from `bun run release:local` was 45,294 compressed bytes, 958 bytes larger than the original. Its SHA-256 was `3bcf4029d48cc16a4d18d00c4ed138d744192f6b9019773bea4ff0d0ad27a175`. This is a local candidate without installed dependencies.

## Pilot load check

The [pilot run](pilots-1.1.0.json) installed that archive and exercised Atelier with SQLite and Vigie with Redis concurrently. Run `bun run pilots:verify` and then `bun run pilots:load --queue` with Docker available. The generator allowed 64 in-flight requests per pilot and a bounded queue. No requests entered the queue. Each pilot completed all 29,750 offered business requests including warmup and recovery, with zero failed or dropped requests.

| Target per pilot | Duration | Atelier p95 / p99 | Vigie p95 / p99 |
| --- | ---: | ---: | ---: |
| 150/s warmup | 5 s | 8.1 / 9.0 ms | 6.0 / 7.0 ms |
| 400/s | 10 s | 8.0 / 32.3 ms | 4.4 / 32.5 ms |
| 1,200/s | 10 s | 6.8 / 7.9 ms | 2.2 / 2.9 ms |
| 2,400/s burst | 5 s | 6.8 / 8.7 ms | 1.9 / 2.5 ms |
| 200/s recovery | 5 s | 8.3 / 10.1 ms | 5.6 / 6.3 ms |

Atelier recorded 5,950 creations with zero overlaps. Vigie checked 5,950 writes across eight stream readers. Both integrity checks passed. This single short run checks behavior under load. It does not measure an improvement over a prior pilot version or establish a sustained rate.
