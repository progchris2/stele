import Redis from "ioredis";
import {Application, ConfigService, Probe} from "../index";
import { resolve } from "node:path";
import { CleanupDeadline, guardedCleanup, isMissingContainer, recoverCreatedContainer, validatedOwnedID } from "./redis-qualification-cleanup";

// Opt-in only: bun packages/core/scripts/verify-redis-readiness.ts --run --evidence <path>
const IMAGE = "sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99";
const args = process.argv.slice(2);
if (!args.includes("--run")) throw new Error("Real Docker qualification requires --run");
const evidenceIndex = args.indexOf("--evidence");
const evidencePath = evidenceIndex >= 0 ? args[evidenceIndex + 1] : undefined;
if (!evidencePath) throw new Error("--evidence <new JSON path> is required");
if (await Bun.file(resolve(evidencePath)).exists()) throw new Error("Refusing to overwrite evidence");
const budgets = { testMs: 90_000, commandMs: 5_000, httpMs: 1_000, pollMs: 8_000,
  probeMs: 150, redisCommandMs: 1_000, redisConnectMs: 700, retryMs: 100,
  retryAttempts: 300, disconnectObservationMs: 1_000, cleanupMs: 25_000 };
const started = Date.now();
const owner = `life02-${crypto.randomUUID()}`;
const clientName = `${owner}-app`;
const observations: Record<string, unknown>[] = [];
const evidence: Record<string, unknown> = {
  qualification: "LIFE-02 opt-in real Redis adapter with explicit application admission",
  scope: "Public Application and Probe source API and actual ioredis PING over HTTP; not internal composition, packaged lifecycle, production acceptance, or exhaustive leak absence",
  startedAt: new Date().toISOString(), imageRequested: IMAGE, owner, clientName, budgets,
  observations, passed: false,
};
let containerID: string | undefined;
let createAttempted = false;
let ownershipValidated = false;
let client: Redis | undefined;
let server: Application | undefined;
let admitted = false;
let reconnectEvents = 0;
let rawCalls = 0;
let activeRaw = 0;
let maxActiveRaw = 0;
const controller = new AbortController();
const watchdog = setTimeout(() => controller.abort(new Error("Overall test deadline exceeded")), budgets.testMs);

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function checkDeadline() { controller.signal.throwIfAborted(); }

async function sleep(ms: number) { await Bun.sleep(ms); checkDeadline(); }

async function command(argv: string[], cleanup = false, cleanupSignal?: AbortSignal): Promise<string> {
  assert(!cleanup || cleanupSignal, "Cleanup command requires a bounded phase signal");
  const timeout = new AbortController();
  const signal = AbortSignal.any([cleanupSignal ?? controller.signal, timeout.signal]);
  signal.throwIfAborted();
  const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  let rejectAbort!: (error: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => {
    try { proc.kill("SIGKILL"); } finally { rejectAbort(signal.reason); }
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => timeout.abort(new Error(`${argv.slice(0, 2).join(" ")} command deadline exceeded`)), budgets.commandMs);
  try {
    const [code, stdout, stderr] = await Promise.race([
      Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]), aborted,
    ]);
    assert(code === 0, `${argv.slice(0, 2).join(" ")} failed (${code}): ${stderr.trim()}`);
    return stdout.trim();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function owned(operation: string, extra: string[] = [], cleanup = false, signal?: AbortSignal) {
  assert(containerID && ownershipValidated, "No ownership-validated container ID");
  return command(["docker", operation, ...extra, containerID], cleanup, signal);
}

async function poll(label: string, test: () => Promise<boolean>) {
  const deadline = Math.min(started + budgets.testMs, Date.now() + budgets.pollMs);
  while (Date.now() < deadline) {
    checkDeadline();
    if (await test()) return;
    await sleep(75);
  }
  throw new Error(`Polling deadline: ${label}`);
}

async function http(path: string, status: number) {
  checkDeadline();
  assert(server, "HTTP server not started");
  const before = Date.now();
  const response = await fetch(`http://127.0.0.1:${server.port}/health/${path}`, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(budgets.httpMs)]),
  });
  const body = await response.text();
  assert(response.headers.get("cache-control") === "no-store", "Missing no-store");
  assert(body === JSON.stringify({ status: response.status === 200 ? "ok" : "unavailable" }), "Unsanitized health body");
  assert(response.status === status, `${path}: expected ${status}, got ${response.status}`);
  return Date.now() - before;
}

async function healthy() {
  try { await http("ready", 200); return true; } catch { checkDeadline(); return false; }
}

// Observer is redis-cli inside only the owned container, never another app client.
async function redisCLI(...args: string[]) {
  assert(containerID, "No owned container");
  return command(["docker", "exec", containerID, "redis-cli", "--raw", ...args]);
}

async function connectionCount() {
  const list = await redisCLI("CLIENT", "LIST");
  return list.split("\n").filter(line => line.split(" ").includes(`name=${clientName}`)).length;
}

let failure: unknown;
try {
  evidence.dockerVersion = await command(["docker", "version", "--format", "{{.Server.Version}}"]);
  evidence.bunVersion = Bun.version;
  evidence.ioredisVersion = (await Bun.file(new URL(import.meta.resolve("ioredis/package.json"))).json()).version;
  const image = JSON.parse(await command(["docker", "image", "inspect", IMAGE]))[0];
  assert(image.Id === IMAGE && image.Os === "linux" && image.Architecture === "arm64", "Unexpected cached image identity/platform");
  evidence.image = { id: image.Id, os: image.Os, architecture: image.Architecture };
  // Allocate an ephemeral loopback port, then pin that dynamically selected port
  // in Docker so stop/start cannot reassign it. A bind race fails, never falls back.
  const reservation = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const selectedPort = reservation.port;
  reservation.stop(true);
  createAttempted = true;
  const createdID = await command(["docker", "create", "--pull=never", "--name", owner,
    "--label", `stele.life02.owner=${owner}`, "--network", "bridge", "--tmpfs", "/data:rw,noexec,nosuid,size=16m", "--publish", `127.0.0.1:${selectedPort}:6379`,
    IMAGE, "redis-server", "--save", "", "--appendonly", "no"]);
  assert(/^[a-f0-9]{64}$/.test(createdID), "Invalid captured container ID");
  containerID = validatedOwnedID(JSON.parse(await command(["docker", "inspect", createdID]))[0], owner, IMAGE);
  ownershipValidated = true;
  evidence.containerID = containerID;
  await owned("start");
  const info = JSON.parse(await owned("inspect"))[0];
  assert(info.Mounts.every((mount: { Type: string }) => mount.Type === "tmpfs"), "Unexpected persistent mounts");
  const binding = info.NetworkSettings.Ports["6379/tcp"][0];
  assert(binding.HostIp === "127.0.0.1", "Redis is not loopback-only");
  const port = Number(binding.HostPort);
  evidence.endpoint = { host: binding.HostIp, port, dynamic: true, dockerVolumes: 0, dataStorage: "ephemeral tmpfs", persistence: false };
  evidence.redisServerVersion = (await redisCLI("INFO", "server")).match(/redis_version:([^\r\n]+)/)?.[1];
  assert(evidence.redisServerVersion, "Missing real Redis server version");
  client = new Redis({ host: "127.0.0.1", port, connectionName: clientName,
    lazyConnect: true, enableOfflineQueue: false, commandTimeout: budgets.redisCommandMs,
    connectTimeout: budgets.redisConnectMs, maxRetriesPerRequest: 1,
    retryStrategy: attempt => attempt <= budgets.retryAttempts ? budgets.retryMs : null });
  const appClient = client;
  client.on("error", () => {});
  client.on("reconnecting", () => { reconnectEvents++; });
  class RedisProbe extends Probe {
    async check() {
      rawCalls++;
      activeRaw++;
      maxActiveRaw = Math.max(maxActiveRaw, activeRaw);
      try { return await appClient.ping() === "PONG"; }
      finally { activeRaw--; }
    }
  }
  class Pilot extends Application {
    override readonly probes = [RedisProbe];
    protected override acceptsTraffic() { return admitted; }
  }
  server = new Pilot({
    config: new ConfigService({HOST:"127.0.0.1",NODE_ENV:"production",LOG_LEVEL:"error"}),
    probeBudgetMs:budgets.probeMs, probeCacheMs:0, shutdownTimeoutMs:750,
  });
  await server.listen(0);
  await http("ready", 503);
  assert(rawCalls === 0, "Admission must prevent raw probes");
  await client.connect();
  admitted = true;
  await poll("initial readiness", healthy);
  assert(await connectionCount() === 1, "Expected one named app connection");
  observations.push({ phase: "initial", readiness: 200, namedConnections: 1 });

  for (let cycle = 1; cycle <= 3; cycle++) {
    await owned("stop", ["--time", "1"]);
    await poll("stopped Redis readiness", async () => {
      try { await http("ready", 503); return true; } catch { return false; }
    });
    await http("live", 200);
    const stopped = JSON.parse(await owned("inspect"))[0];
    assert(!stopped.State.Running, "Container not stopped");

    await owned("start");
    const restarted = JSON.parse(await owned("inspect"))[0];
    assert(Number(restarted.NetworkSettings.Ports["6379/tcp"][0].HostPort) === port, "Restart changed endpoint");

    await poll("same-client recovery", healthy);
    const count = await connectionCount();
    assert(count === 1 && client === appClient, "Connection count/client identity changed");
    observations.push({ phase: "stop-start", cycle, stoppedRunning: false, outageReadiness: 503,
      liveness: 200, recoveredReadiness: 200, namedConnections: count, sameClient: true });
  }
  
  await http("ready", 200);
  const beforePauseCalls = rawCalls;
  await owned("pause");
  const latencies = await Promise.all(Array.from({ length: 32 }, () => http("ready", 503)));
  await http("live", 200);

  for (let retry = 0; retry < 5; retry++) await http("ready", 503);

  assert(rawCalls - beforePauseCalls === 1 && activeRaw === 1 && maxActiveRaw === 1,
    "Paused concurrent/timed-out probes multiplied raw operations");
  observations.push({ phase: "paused", concurrentRequests: 32, sequentialRetries: 5,
    rawOperations: rawCalls - beforePauseCalls, maxActiveRaw, maxHttpLatencyMs: Math.max(...latencies),
    readiness: 503, liveness: 200 });

  await owned("unpause");
  await poll("unpause recovery", healthy);
  assert(await connectionCount() === 1, "Named connection count after unpause");
 
  observations.push({ phase: "unpause-recovery", readiness: 200, namedConnections: 1, sameClient: client === appClient });
  admitted = false;
  const beforeWithdrawal = rawCalls;
  await http("ready", 503); await http("live", 200);
  assert(rawCalls === beforeWithdrawal, "Withdrawn admission invoked Redis");

  client.disconnect();
  await poll("named connection disappears", async () => await connectionCount() === 0);
  const eventsAtDisconnect = reconnectEvents;
  assert(await connectionCount() === 0, "Named connection reappeared");
 
  await owned("stop", ["--time", "1"]);
  await sleep(budgets.disconnectObservationMs);
  assert(reconnectEvents === eventsAtDisconnect && client.status === "end", "Reconnect after disconnect");

  observations.push({
    phase: "disconnect", namedConnections: 0, redisStoppedDuringObservation: true, status: client.status,
    reconnectEventsBefore: eventsAtDisconnect, reconnectEventsAfter: reconnectEvents,
    observationMs: budgets.disconnectObservationMs, exhaustiveLeakAbsence: false });
  evidence.passed = true;
} catch (error) {
  failure = error;
  evidence.error = error instanceof Error ? error.message : String(error);
} finally {
  clearTimeout(watchdog);
  admitted = false;
  // This deadline is independent of the expired test watchdog. Phase caps leave
  // time for removal, daemon-side verification and evidence even after hangs.
  const deadline = new CleanupDeadline(budgets.cleanupMs);
  const cleanup: Record<string, unknown> = { disconnected: false, removed: false, removalVerified: false };
  evidence.cleanup = cleanup;
  try {
    const errors = await guardedCleanup(deadline, [
      { name: "disconnect", capMs: 1_000, run: async signal => {
        client?.disconnect();
        while (client && client.status !== "end") { signal.throwIfAborted(); await Bun.sleep(10); }
        cleanup.disconnected = true;
      } },
      { name: "serverStop", capMs: 1_000, run: async () => { if (server) await server.stop(); cleanup.serverStopped = true; } },
      { name: "recoverCreate", capMs: 5_000, run: async signal => {
        if (!createAttempted || ownershipValidated) return;
        // The only name-based operation: inspect EXACTLY our generated name.
        // A killed Docker CLI does not cancel the daemon's create transaction.
        containerID = await recoverCreatedContainer(owner, IMAGE, async (name, phaseSignal) =>
          JSON.parse(await command(["docker", "inspect", name], true, phaseSignal))[0], signal);
        ownershipValidated = true;
        evidence.containerID = containerID;
        cleanup.recoveredCreateID = true;
      } },
      { name: "unpause", capMs: 4_000, run: async signal => {
        if (!ownershipValidated) return;
        let state;
        try { state = JSON.parse(await owned("inspect", [], true, signal))[0]; }
        catch (error) { if (isMissingContainer(error)) return; throw error; }
        if (state.State.Paused) await owned("unpause", [], true, signal);
        cleanup.unpaused = true;
      } },
      { name: "remove", capMs: 5_000, run: async signal => {
        if (ownershipValidated) await owned("rm", ["--force", "--volumes"], true, signal);
      } },
      // Always verify, even if rm timed out: SIGKILL only kills the CLI, and
      // the daemon may have completed removal despite an ambiguous result.
      { name: "verifyRemoval", capMs: 5_000, run: async signal => {
        if (!ownershipValidated) {
          assert(!createAttempted, "Create outcome unresolved; no validated ID available for removal");
          return;
        }
        while (true) {
          signal.throwIfAborted();
          try { await owned("inspect", [], true, signal); }
          catch (error) {
            if (!isMissingContainer(error)) throw error;
            cleanup.removed = true; cleanup.removalVerified = true;
            return;
          }
          await Bun.sleep(50);
        }
      } },
    ]);
    cleanup.errors = errors;
    cleanup.elapsedMs = Date.now() - deadline.started;
    if (Object.keys(errors).length) {
      evidence.passed = false;
      failure ??= new Error(`Cleanup failed: ${JSON.stringify(errors)}`);
    }
    evidence.elapsedMs = Date.now() - started;
    evidence.finishedAt = new Date().toISOString();
    // Evidence gets the remaining global budget, not an unbounded finally await.
    await deadline.run("evidence", 2_000, () => Bun.write(resolve(evidencePath), JSON.stringify(evidence, null, 2) + "\n"));
  } catch (error) {
    failure ??= error;
    evidence.passed = false;
    console.error("Cleanup/evidence failure:", error, JSON.stringify(evidence));
  } finally {
    deadline.close();
  }
}
if (failure) throw failure;
console.log(`Real Redis qualification passed; evidence: ${evidencePath}`);
