# Native gRPC on Bun — phase 5A

**Selected for phase 5B: Connect-Node 2.4.2 with Protobuf-ES 2.17.0 in
native gRPC mode.** Both candidates passed on Ubuntu and macOS after the
Node control was corrected. Connect-Node uses the generated service
descriptors directly, which gives it the simpler generation step. The lab
keeps grpc-js as a comparison. At the end of phase 5A, no Stele package depended on either engine.

## Reproduce

Follow the [isolated installation and generation steps](README.md), then run

```sh
bun run --cwd experiments/grpc-interop reference
bun run --cwd experiments/grpc-interop test
bun run --cwd experiments/grpc-interop interop
```

The lab pins Bun 1.4.2, grpc-js 1.14.7 with ts-proto 2.25.26, Connect and
Connect-Node 2.4.2 with Protobuf-ES 2.17.0, Buf 1.76.0, grpcio and grpcio-tools
1.86.1 and Python Protobuf 7.37.1. Node 26.0.0 runs the same TypeScript files
as a control. The generated RPCs use native gRPC over HTTP/2. Connect and
gRPC-Web routing are disabled. Python uses grpcio in both directions.

## Results

Each cell gives the number of passing rows out of 84, followed by their
summed durations in milliseconds. One cell covers 14 scenarios in both
directions, each repeated three times. Four workers overlap. These durations
include process startup, work, cleanup and rebinding. They vary with system
load and cannot be read as RPC latency.

| System and Python | grpc-js on Bun | grpc-js on Node | Connect-Node on Bun | Connect-Node on Node |
| --- | ---: | ---: | ---: | ---: |
| macOS arm64, 3.14.6 | 84/84 · 16,089 | 84/84 · 22,161 | 84/84 · 16,336 | 84/84 · 26,809 |
| Debian 13 arm64 in Docker, 3.14.11 | 84/84 · 17,903 | 84/84 · 21,335 | 84/84 · 17,398 | 84/84 · 20,319 |
| [Ubuntu, 54d9c3a](https://github.com/progchris2/stele/actions/runs/53222956583/job/164817767908), 3.14.6 | 84/84 · 24,694 | 84/84 · 39,714 | 84/84 · 26,427 | 84/84 · 46,759 |
| [macOS, 54d9c3a](https://github.com/progchris2/stele/actions/runs/53222956583/job/164817768168), 3.14.6 | 84/84 · 32,741 | 78/84 · 48,699 | 84/84 · 34,222 | 84/84 · 56,440 |
| [Ubuntu, 3bde0d3](https://github.com/progchris2/stele/actions/runs/53224417465/job/164822483251), 3.14.6 | 84/84 · 35,441 | 84/84 · 60,211 | 84/84 · 39,564 | 84/84 · 72,363 |
| [macOS, 3bde0d3](https://github.com/progchris2/stele/actions/runs/53224417465/job/164822483089), 3.14.6 | 84/84 · 33,626 | 84/84 · 45,274 | 84/84 · 30,984 | 84/84 · 53,209 |

The decision uses the paired runs on `3bde0d3`. Both ran in collection
mode and passed 18 tests and 336 measurements each. Each matrix includes
48 live cancellation acknowledgements, 24 successful TLS calls carrying
a credential and 48 failed handshakes with zero credential headers.
The [Ubuntu report](https://github.com/progchris2/stele/actions/runs/53224417465/artifacts/18435546694)
and [macOS report](https://github.com/progchris2/stele/actions/runs/53224417465/artifacts/18435796216)
are retained for 14 days. After successful preparation, CI runs the matrix
even if Vitest fails and saves the sanitized observations even if the
matrix fails. Either failure fails the job.

### Initial hosted macOS failure

The grpc-js Node client lost the certificate diagnostic in all three
`unknown-ca` and all three `wrong-name` trials. The server received zero
credential headers and decoded zero requests. With IPv4 first in the DNS
results, grpc-js tried `::1` after the certificate rejection on IPv4 and
reported the last connection refusal. The Python server listens only on
`127.0.0.1`. Reversing the DNS order reproduced the expected TLS errors.

The client now dials that IPv4 address directly and verifies the certificate
against the fixed name `localhost`. A regression test exercises both DNS
orders with valid credentials, an untrusted CA and a mismatched name.
An undifferentiated `UNAVAILABLE` still fails the negative probes.

## What was measured

- `reserve` checks the receipt and distinct initial and trailing metadata.
  `watch` races two reservations, checks the initial and changed 64-bit
  revisions, then requires cancellation at both peers. `count` checks empty
  and nonempty streams. `duplex` gates the second write on the first read
  and the second response on the client closing its sending side.
- `partial` requires one valid response plus initial metadata followed by
  `PERMISSION_DENIED` and the trailing marker. `cancel-server` terminates
  after one message with `CANCELLED`. An HTTP success or an early end of
  iteration cannot satisfy either check.
- `expired` requires zero service calls. Connect uses an already aborted
  signal carrying the elapsed deadline. `deadline` checks a live call,
  one response and server cancellation. An early prototype ended a Connect
  generator normally on abort, occasionally sending OK on both runtimes.
  Propagating the signal reason fixed the adapter.
- After `watch` and `deadline`, the client keeps its channel open and sends
  an empty `CountStock` with a fresh two-second deadline. The server waits
  for the stream's cancellation signal before replying. The original status
  is captured first. Success requires `acknowledged=true` before channel
  closure, plus exactly four service calls for `watch` or two for `deadline`.
- `slow` pauses consumption for a second RPC on the channel, then yields
  between 128 ordered 32 KiB values. Production memory bounds remain
  untested.
- `oversize` calibrates a small request before sending a request larger than
  65,536 bytes. Only the test sender raises its cap. The server must see
  both requests (`authHeaders=2`) to rule out local sender rejection.
  Require `RESOURCE_EXHAUSTED`, one service invocation and no further decoder
  access. The `decoded` counter observes the public request deserializer
  for grpcio and grpc-js. Connect exposes shared binary options. Its public
  read option is accessed once before the calibration handler and copied
  once by the response writer. The final count must stay at two. This
  diagnostic depends on the pinned Protobuf-ES version.
- `tls` checks a temporary trusted authority. `unknown-ca` and `wrong-name`
  require the corresponding certificate error and zero incoming credential
  headers, codec accesses and service calls. The `authHeaders` counter is
  calibrated to one on the trusted call. It observes metadata before decoding
  via grpcio's server interceptor, grpc-js's metadata listener or the HTTP/2
  stream event for Connect. Only the count is retained. The endpoints verify
  the localhost DNS name or the loopback IP, both present on the valid
  certificate. The negative certificate has only a mismatched DNS subject
  alternative name. Connect clients report these
  local handshake errors as INTERNAL. The other clients report UNAVAILABLE.
- `loss` cuts the TCP relay on the mutation signal, before a response.
  The server stays reachable and must count exactly one invocation, one
  mutation and one cancellation. The client must receive no message or
  application metadata. grpcio and grpc-js disable retries explicitly.
  Connect has no retry interceptor. A severed connection has no remote
  status. Connect clients observed CANCELLED or UNAVAILABLE. In an
  additional Linux sample, Node saw 17 CANCELLED and one UNAVAILABLE, Bun
  saw 18 CANCELLED. All 36 calls met the same execution and delivery checks.
  The effect remains uncertain to the caller. Never replay the command.

## Decision and limits

The agreed tie-breaker was generation simplicity, then measured cost.
For this schema, Protobuf-ES produces one 180-line file with `target=ts`.
The 709-line ts-proto output includes dedicated grpc-js bindings and
requires three options in [the generator configuration](buf.gen.yaml).
Both stacks preserve 64-bit values. The difference in generation settled
the choice. The Bun duration totals favor grpc-js on Ubuntu and Connect-Node
on macOS, so these runs give no consistent speed advantage.

The checker now qualifies only Connect-Node. Every Connect-Node trial and
every Node control must pass. Both engines still run and no failures are
exempted. Phase 5A covers interoperability on loopback. Framework integration,
production capacity and behavior under sustained load remain to be tested.
