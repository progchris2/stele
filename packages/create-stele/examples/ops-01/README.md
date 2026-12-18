# OPS-01 local stateless Docker pilot

## Stele 1.0.1

From the repository root, run `bun run release:local`. With the pinned Bun image already cached in Docker, use `bun run qualify:deployment` to test the two candidates and rollback. For an interactive run on loopback, use the commands below.

```sh
docker build --network=none --build-arg RELEASE=A --build-arg OWNER=local-demo -t stele-local-demo:1.0.1 dist/1.0.1/pilot
docker run --rm --read-only --cap-drop=ALL -e DEPENDENCY=good -e OPS_FIXTURE=0 -p 127.0.0.1:8080:8080 -p 127.0.0.1:8081:8081 stele-local-demo:1.0.1
```

Check `http://127.0.0.1:8080/hello` and `http://127.0.0.1:8081/health/ready`. Use SIGTERM for graceful shutdown. The Dockerfile is for a stateless local pilot.

The current example uses two Application subclasses. Business on 8080 owns a Service and serves GET /hello. Management on 8081 remains available while business requests drain. Both listeners use a Dependency probe and withdraw readiness before shutdown. OPS_FIXTURE=1 enables local unauthenticated controls. Publish both ports to loopback only during local tests.

The packed CLI check typechecks and bundles this example against the installed core archive, then runs the two listeners on loopback and checks withdrawal, drain and shutdown order. The R3 results below describe the archived version only. The previous routes.yml is retained for historical reference.

## Historical R3 architecture

The archived example imports only public exports from the original core package. Its lifecycle/resources are application-owned, without private composition or DI lifecycle claims.

- Business traffic uses `Kernel` on container port **8080**. The immutable image supplies release A or B; `/hello` returns that identity.
- Management uses a dedicated `Bun.serve` on validated, different `MANAGEMENT_PORT` (**8081** in these images). It shares the same `HealthModule` handlers, dependency probe, and `isReady` lifecycle state.
- Both listeners bind `0.0.0.0` inside Docker, but their dynamic published host ports bind **127.0.0.1 only**. The qualifier verifies both bindings separately.
- Readiness starts false, becomes true only after business startup, and withdraws synchronously before business shutdown. Management remains alive during Kernel drain and closes **last**, after quiescent business work and resource cleanup.
- `Kernel.stop()` delegates to Bun's `server.stop(false)`, which closes the business listener. **This design does not claim business-port readiness 503 after listener closure.** Orchestration probes management, where withdrawal is observable as HTTP 503.
- `OPS_FIXTURE=1` explicitly enables the business `/fixture/slow` handler and management `GET /fixture/state` / `POST /fixture/release`. These unauthenticated controls are **local qualification only**, not a production administration/security guarantee; management controls are absent with `OPS_FIXTURE=0`. The held request proves resource retention through settlement; no secrets, database or data rollback are involved.

`lifecycle.ts` synchronously withdraws admission, bounds shutdown, retains resources for pending/unknown business work, preserves drain errors, and closes management in a final phase even when cleanup fails. Kernel drain is 5s; application shutdown 8s. Docker grace is 10s. The driver has a single hard monotonic **25s resource-cleanup deadline** covering Docker/HTTP commands and output reads. A stop failure does not skip independent removal of a verified stopped container. Failure-evidence output is separately watchdog-bounded so an expired cleanup deadline cannot silently skip reporting.

## R3: one real execution, scoped local pilot PASSED

Before R3, a read-only audit identified the display-guard, expected-image and completion-based window-count defects. `pre-r3-audit.json` records those findings; `historical-r3-baseline.json` records 35 SHA256 baselines, including original R1/R2 packed-consumer artifacts. R1/R2 evidence, audits and historical archives were not overwritten.

### Authoritative, redacted invariants

The guard now requests semantic `docker container inspect` records using **full actual container and image IDs**, not display tags or truncated mount summaries. It covers full **Config** (including the structured label map and ordered Env/Cmd/Entrypoint), all **HostConfig** settings, complete actual **Mounts** records, structured **NetworkSettings.Ports/Networks**, and stable state including Running, StartedAt and RestartCount. Mount source, destination, modes/options and binding differences are not ignored.

Canonicalization sorts object keys. It normalizes only known unordered actual-mount records, port-binding records and network alias/DNS-name lists; other arrays and duplicates retain meaning. Label values containing commas are never split. Uptime/display size, PID, runtime counters, and health-check logs/failing-streak are excluded under the explicit frozen policy. No unrelated application logs are requested.

Raw unrelated configuration—including environment values, labels, names/arguments, mount sources/options and HostConfig—is processed only in memory. Evidence contains safe full IDs/state and **keyed HMAC-SHA256 component/invariant hashes**, not plaintext configuration. Inspection error output is redacted. One random campaign key is retained only in memory and is never archived; hashes can be compared within the campaign but cannot be independently recomputed later without that key. Docker runtime metadata is allowlisted rather than dumping proxy/credential-bearing settings.

Each owned-container registration stores its intended immutable image ID **before create**. Every exact-name ambiguous-create recovery, start, stop and removal verification requires the full container ID, exact name, structured owner label and actual Image ID. A wrong-image container is not authorized for deletion, even if its other ownership fields match. The cached base guard separately verifies the intended image ID remains present; a comparison failure cannot skip that check or historical-hash verification.

### Issuance-based traffic accounting

Every offered request gets an ID and timestamp **at issuance**, before asynchronous completion. Windows capture issuance-counter boundaries and use half-open **[start, end)** timestamp membership. Final accounting retains responses completed after a window and separately reports carried-in completions without counting them as offers. Every offered ID—including any drop—must have exactly one outcome. The pace is **nominal 20/s**, not calibrated fixed-rate traffic or a guarantee of exactly 20 offers in each one-second window.

### Actual R3 results

- **100 offered / 100 outcomes / 100 completed**; **0 errors, 0 drops, 0 wrong snapshot identities**.
- Original A, good B and recreated A each passed **three consecutive management-ready 200 probes**, business hello identity, and management liveness.
- Bad B returned management **live 200 / ready 503**; refusal preserved the exact A container. Good B used the **same immutable B image**.
- Before each switch, the old deployment admitted a held business request. After SIGTERM, management returned **503**, with readiness false, resources alive and Kernel work pending. Release completed the expected old-release response; resource cleanup followed drain, management closed last, and both deployments exited naturally **0**.
- Original A was destroyed before rollback; recreated A used the **retained original A image**, without rebuilding or keeping original A running. Full restored observation and smoke completed.

| Measurement | A / promotion | B / rollback |
| --- | ---: | ---: |
| Natural drain, including driver checks | 200.98ms | 229.36ms |
| Withdrawal observed after Docker signal-command completion | 0.342ms | 0.333ms |
| First sampled success completed after switch | 36.52ms | 10.09ms |

| Window | Actual offers / completions | Duration | Actual offered rate |
| --- | ---: | ---: | ---: |
| Stable A | 19 / 19 | 1,000.31ms | 18.99/s |
| Stable B | 20 / 20 | 1,002.04ms | 19.96/s |
| Restored A | 19 / 19 | 1,002.02ms | 18.96/s |

Stable A's carried-in request `0` is explicitly excluded from its offer count. Measured issuance gaps averaged **51.43ms**, maximum **52.81ms**; these are actual pacing measurements, not a 50ms continuous-availability guarantee. Timings use the local driver's clock only; signal-command completion is not in-process signal-delivery timing.

Cleanup completed in **3,178.86ms**, below the hard **25s** deadline. Every stopped owned container exited **0**, no SIGKILL occurred, and no owned containers/images remained. Semantic hashes matched for all **69 pre-existing containers**, including stopped containers. The intended cached base image remained present. All **35 historical file hashes** were preserved.

Budgets were unchanged: normal request **1s**, readiness **10s / 3 consecutive successes**, held/drain fixture **5s**, application shutdown **8s**, Docker grace **10s**, resource cleanup **25s**. The Linux ARM64 bundled consumer independently installed and typechecked; production logging ran under **Bun 1.4.2** using the pinned cached base and network-disabled Docker builds.

### Evidence and validation

- `docs/evidence/ops-01-local-deployment-2026-10-08-r3.json`
- `docs/evidence/ops-01-local-deployment-2026-10-08-r3.freeze.json` — written before the first container starts, including exact invariant/ownership/accounting policy and budgets.
- `packages/create-stele/examples/ops-01/artifacts-r3/` — 11 exclusively retained archive/lock/bundle/manifest/config/executed-source files, plus their manifest. Source snapshots were copied directly before freeze, not reconstructed after execution.
- `packages/create-stele/examples/ops-01/r3-audit.json` — read-only post-run verification of frozen evidence, retained/current source hashes, redacted inventory shape and historical preservation; not another campaign.

The full workspace suite passed **464 tests across 50 files**, and workspace typecheck passed. Tests cover semantic image/configuration/mount/options/label/port changes, redaction, wrong-image ownership refusal, issuance membership and response tails, management lifecycle/resource retention, and hard deadlines. The independent packed consumer also typechecked. No existing production/core/template/CI/global-doc files changed and no commits were created.

Run command: `bun packages/create-stele/scripts/qualify-deployment.ts`. It now **refuses another R3 execution** because the exclusive evidence exists. R3 ran exactly once. This is scoped local stateless qualification, not general G2/production acceptance or continuous zero-unavailability proof.

## R2: one real execution; scenario completed, overall report FAILED

The qualifier ran exactly once for R2. The packed public consumer independently installed and typechecked, then bundled to self-contained Bun JavaScript. Both immutable Linux ARM64 images were built with `--network=none --pull=false` using the cached digest-pinned base; containers used `--pull=never`. Production Pino logging worked under Linux **Bun 1.4.2**. No host node_modules were copied into Linux.

| Executed check | Result |
| --- | --- |
| A: three consecutive management ready probes + business hello; full stable window | Passed |
| Bad B: management live 200 / ready 503; refusal preserves exact running A | Passed |
| Good B: same immutable B image, three ready probes + hello | Passed |
| Hold A before promotion; management ready 503 while resources remain alive; release completes old-A body; natural exit 0 | Passed |
| Destroy original A container, retain original A image, recreate and qualify A without rebuilding | Passed |
| Rollback to recreated A; hold/drain B with readiness 503, resource retention, complete B response, natural exit 0 | Passed |
| Full restored-A observation window and final hello | Passed |
| All owned containers/images removed; pinned base retained; no SIGKILL | Passed |
| Raw untouched-container display comparison | **Failed: reordered Mounts display** |

The original R2 report remains `status: "failed"`. Its only cleanup guard error was comparing raw `docker ps` JSON byte-for-byte: the auth-server `Mounts` summary contained the same entries in a different order. No other recorded display fields changed. Display image tags and truncated mount summaries are not authoritative image/configuration evidence. A read-only post-run audit confirms the normalized recorded inventories match; this **does not rewrite the campaign as passed** and is not another campaign. Recorded display summaries are not complete configuration attestation.

The first post-run display normalizer was not an authoritative configuration guard: comma-splitting labels was lossy, mounts could be truncated, and image tags did not attest actual image IDs. R3 replaces it with semantic inspect hashes. Neither correction retroactively changes R2's failed status. Frozen historical hashes describe the executed code, not current corrected files; `r2-audit.json` and its exact historical archive manifest remain untouched.

### Measured results

- **106 offered / 106 completed** traffic requests, **0 errors, 0 drops, 0 wrong selected-target identities**.
- Each stable A, stable B, and restored A window exceeded **1,000ms**. Recounting by actual issuance timestamp gives **19 / 20 / 20 offered requests**, respectively. The former stable-A count of 20 was a completion-array delta that incorrectly included carried-in request `0`; R2's frozen records are retained unchanged.
- A drain: **254.54ms**, natural exit **0**; B drain: **210.08ms**, natural exit **0**.
- Management withdrawal observed **0.40ms / 0.41ms after Docker signal-command completion**. These are driver observations, not signal-delivery latency measured inside the application.
- First sampled successes after promotion / rollback completed after **12.49ms / 17.48ms**.
- Resource cleanup completed in **1,447.02ms**, below the hard 25s deadline; no owned containers or images remained.

The frontdoor atomically snapshots the upstream before any await and records the admission ID and exact business/management endpoints. It consumes upstream response bodies before completion, with no application retries. An old release is legitimate only for its captured admission snapshot. Normal requests have a 1s budget; the explicitly held slow fixture alone uses the frozen 5s drain budget. Readiness has a 10s total gate with three consecutive successes. Traffic is nominally paced at 20/s with an eight-in-flight cap, not a calibrated fixed-rate benchmark. Driver elapsed timings use only its own `performance.now`; wall/child log times are diagnostic. Sampled success is **not continuous availability proof** or proof of a mathematically zero unavailable interval.

## Evidence, archives, and validation

R2 evidence and pre-container-start freeze are exclusive-create:

- `docs/evidence/ops-01-local-deployment-2026-10-08-r2.json`
- `docs/evidence/ops-01-local-deployment-2026-10-08-r2.freeze.json`
- `packages/create-stele/examples/ops-01/r2-audit.json` — read-only post-run interpretation, original evidence hashes, and durable archive manifest.

`artifacts-r2/` retains the packed core archive, lock, bundled JS, consumer manifest/config, and executed example source snapshots. Historical qualifier/helper snapshots were reconstructed by reversing only the post-run comparison edits, then **verified against the exact frozen SHA256 before exclusive creation**. The audit records that provenance. No platform-specific node_modules were archived. The evidence includes the base and immutable image metadata, dependency versions/manifest hashes, source/lock/archive/bundle hashes, host/Docker CPU/runtime information, gates, ownership labels, admissions and traffic.

The unit suite covers ownership, failed promotion preservation, immutable admission snapshots, expected statuses, management withdrawal while business stop is pending, resource retention for unknown/pending drain, management closure after cleanup exceptions, hard-clock deadline exhaustion and hung output promises. Workspace typechecking requires the public package to resolve locally; an ignored symlink in this example's node_modules points to the installed packed consumer. The independent R2 and R3 consumers did not rely on that symlink or the workspace test alias.

The current qualifier targets the separately authorized R3 evidence names, not R2. Do not delete, overwrite or silently rerun any campaign's frozen evidence to manufacture a pass. R2 was executed only once.

## Preserved R1 failure

`docs/evidence/ops-01-local-deployment-2026-10-08.json` and its `.freeze.json` remain unchanged. R1 attempted same-business-port readiness after SIGTERM, got ECONNRESET, and did not reach rollback. Its 45 partial traffic samples were not full-campaign proof; A ultimately required SIGKILL/exit 137. Initial cleanup raced Docker grace; `cleanup-recovery.json` records subsequent full-ID/exact-name/label verified removal. R1's failure is not reclassified by the new management architecture.

## Limits

Only a local stateless pilot: no G2/general production acceptance, production management endpoint security, secrets, database/data rollback, multi-host/network-partition, sustained load, or DI shutdown-order claims. Containers are nonroot with read-only root filesystems, bounded writable tmpfs, no anonymous/host volumes, and disabled metrics. Existing containers on ports **4444, 5454, 6379** and the cached base were never modified. No core, production template, CI or existing global documentation changes; no commits.
