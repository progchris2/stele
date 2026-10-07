import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

const budgets = { gracefulDrainMs: 1_000, timeoutDrainMs: 100, supervisorGraceMs: 800, observationMs: 5_000 };
type Event = { event: string; at: number; signal?: string; sameOperation?: boolean; pending?: boolean };
type RequestOutcome = { route: string; status?: number; body?: string; error?: string };
const sha256 = (source: string | Uint8Array) => createHash("sha256").update(source).digest("hex");
async function sourceHashes(root: string, paths: string[]) {
  return Promise.all(paths.map(async (path) => ({ path, sha256: sha256(await readFile(join(root, path))) })));
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function port(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert(address && typeof address !== "string", "No allocated port");
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}
async function reuse(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close((error) => error ? reject(error) : resolve()));
  });
}

export async function qualifyTraffic(appRoot: string, archives: string[], evidencePath?: string): Promise<void> {
  const original = await readFile(join(appRoot, "main.ts"), "utf8");
  assert(original.includes("export function shutdown()"), "Generated entrypoint must export shutdown");
  assert(original.includes("routeHandlers: await app.getRouteHandlers(),"), "Cannot inject Kernel budget");
  await writeFile(join(appRoot, "src/modules/hello/hello.module.ts"), await readFile(join(import.meta.dir, "traffic-module.fixture.txt")));
  await writeFile(join(appRoot, "qualification.ts"), await readFile(join(import.meta.dir, "traffic-entry.fixture.ts")));
  const routesPath = join(appRoot, "src/conf/routes/routes.yml");
  await writeFile(routesPath, `${await readFile(routesPath, "utf8")}\n  - method: GET\n    path: /qualification/slow\n    handlerKey: qualificationSlow\n\n  - method: GET\n    path: /qualification/stream\n    handlerKey: qualificationStream\n`);
  const signalCallback = "function handleSignal(): void {\n  void shutdown().catch((error: unknown) => {";
  assert(original.includes(signalCallback), "Cannot observe generated signal callback");
  for (const signal of ["SIGTERM", "SIGINT"]) {
    assert(original.includes(`process.once("${signal}", handleSignal);`), `Cannot observe ${signal} registration`);
  }
  // Observe the actual owner callback and its returned promise without replacing
  // shutdown logic or changing the owner's rejection/exitCode handling.
  const observedMain = original.replace(signalCallback, `let qualificationOperation: Promise<void> | undefined;
let qualificationPending = false;
function handleSignal(signal: string): void {
  const operation = shutdown();
  if (!qualificationOperation) {
    qualificationOperation = operation;
    qualificationPending = true;
    void operation.then(() => { qualificationPending = false; }, () => { qualificationPending = false; });
  }
  process.send?.({ event: "signal:callback", signal, sameOperation: operation === qualificationOperation, pending: qualificationPending, at: Date.now() });
  void operation.catch((error: unknown) => {`)
    .replace('process.once("SIGTERM", handleSignal);', 'process.once("SIGTERM", () => handleSignal("SIGTERM"));')
    .replace('process.once("SIGINT", handleSignal);', 'process.once("SIGINT", () => handleSignal("SIGINT"));');
  const evidence = {
    bun: Bun.version, platform: process.platform, arch: process.arch, budgets,
    artifacts: await Promise.all(archives.map(async (path) => ({ name: path.split("/").pop(), sha256: createHash("sha256").update(await readFile(path)).digest("hex") }))),
    originalGeneratedMainSha256: sha256(original),
    qualificationSources: await sourceHashes(import.meta.dir, ["verify-scaffold.ts", "qualify-traffic.ts", "traffic-module.fixture.txt", "traffic-entry.fixture.ts"]),
    scenarios: [] as Record<string, unknown>[],
  };
  try {
    for (const mode of ["graceful", "late-settlement-timeout", "noncooperative"] as const) {
      const httpPort = await port();
      const drainMs = mode === "graceful" ? budgets.gracefulDrainMs : budgets.timeoutDrainMs;
      await writeFile(join(appRoot, "main.ts"), observedMain.replace("routeHandlers: await app.getRouteHandlers(),", `routeHandlers: await app.getRouteHandlers(),\n  shutdownTimeoutMs: ${drainMs},`));
      await writeFile(join(appRoot, ".env"), `HOST=127.0.0.1\nPORT=${httpPort}\nMETRICS_PORT=0\nNO_COLOR=1\n`);
      const events: Event[] = [];
      const child = Bun.spawn(["bun", "run", "qualification.ts"], {
        cwd: appRoot, stdout: "pipe", stderr: "pipe",
        ipc(message) { if (message && typeof message === "object" && "event" in message) events.push(message as Event); },
      });
      const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const record: Record<string, unknown> = {
              mode, drainMs, events, emergencyCleanup: false,
              workPolicy: "IPC-gated work observes abort but settles only on explicit release",
              exercisedSources: await sourceHashes(appRoot, ["main.ts", "qualification.ts", "src/modules/hello/hello.module.ts", "src/conf/routes/routes.yml", ".env", "tsconfig.json"]),
            };
      evidence.scenarios.push(record);
      const wait = async (name: string) => {
        const end = Date.now() + budgets.observationMs;
        while (!events.some((event) => event.event === name)) {
          assert(Date.now() < end && child.exitCode === null, `Missing ${name} in ${mode}`);
          await Bun.sleep(5);
        }
      };
      const controller = new AbortController();
      let requests: Promise<RequestOutcome>[] = [];
      let reaped = false;
      let supervisorTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await wait("entry:ready");
        requests = ["slow", "stream"].map((route) => fetch(`http://127.0.0.1:${httpPort}/qualification/${route}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(budgets.observationMs)]),
        }).then(async (response) => ({ route, status: response.status, body: await response.text() }), (error: unknown) => ({ route, error: String(error) }))
                  .catch((error: unknown) => ({ route, error: String(error) })));
        await Promise.all([wait("handler:entered"), wait("stream:entered")]);
        const signalAt = Date.now();
        record.signalAt = signalAt;
        record.signals = ["SIGTERM", "SIGINT"];
        child.kill("SIGTERM");
        child.kill("SIGINT");
        const escalation = mode === "noncooperative" ? new Promise<void>((resolve) => {
          supervisorTimer = setTimeout(() => {
            record.liveAtPolicyDeadline = child.exitCode === null;
            record.policyEscalation = { signal: "SIGKILL", at: Date.now(), reason: "fixed supervisor grace deadline", gracefulCleanup: false };
            child.kill("SIGKILL");
            resolve();
          }, Math.max(0, signalAt + budgets.supervisorGraceMs - Date.now()));
        }) : undefined;
        const callbacksDeadline = Date.now() + budgets.observationMs;
        while (events.filter((event) => event.event === "signal:callback").length < 2) {
          assert(Date.now() < callbacksDeadline && child.exitCode === null, `Missing overlapping signal callbacks: ${mode}`);
          await Bun.sleep(5);
        }
        const callbacks = events.filter((event) => event.event === "signal:callback");
        assert(callbacks.length === 2 && ["SIGTERM", "SIGINT"].every((signal) => callbacks.filter((event) => event.signal === signal).length === 1), "Both owner signal callbacks must run exactly once");
        assert(callbacks.every((event) => event.sameOperation === true && event.pending === true), "Signal callbacks did not join the same pending shutdown");
        assert(!events.some((event) => event.event.endsWith(":settled") || event.event === "resource:stop"), "Work settled before both signal callbacks joined");
        record.overlappingShutdownObserved = true;
        if (mode === "graceful") {
          record.releaseAt = Date.now();
          child.send({ command: "release" });
          await wait("resource:closed");
          child.send({ command: "disconnect" });
        } else {
          await wait("shutdown:timeout-observed");
          await Promise.all([wait("handler:aborted"), wait("stream:aborted")]);
          for (const name of ["handler:aborted", "stream:aborted"]) {
            assert(events.filter((event) => event.event === name).length === 1, `${name} must be observed exactly once`);
          }
          assert(!events.some((event) => event.event === "resource:stop"), "Resources released with work pending");
          if (mode === "late-settlement-timeout") {
            record.releaseAt = Date.now();
            child.send({ command: "release" });
            await Promise.all([wait("handler:settled"), wait("stream:settled")]);
            child.send({ command: "retry" });
            await wait("shutdown:retry-complete");
          } else {
            await escalation;
            assert(record.liveAtPolicyDeadline, "Noncooperative process did not retain its live handle");
          }
        }
        const exitCode = await Promise.race([child.exited, Bun.sleep(budgets.observationMs).then(() => { throw new Error(`Exit deadline exceeded: ${mode}`); })]);
        reaped = true;
        record.exitCode = exitCode;
        record.signalCode = child.signalCode;
        record.exitAt = Date.now();
        record.signalToExitMs = Date.now() - signalAt;
        record.naturalExit = mode !== "noncooperative";
        if (mode === "noncooperative") {
          assert(child.signalCode === "SIGKILL", "Supervisor escalation did not produce SIGKILL exit");
          assert(!events.some((event) => event.event === "resource:stop" || event.event.endsWith(":settled")), "Noncooperative work unexpectedly cleaned up");
        } else {
          assert(exitCode === (mode === "graceful" ? 0 : 1), `Unexpected exit code ${exitCode}: ${mode}`);
          for (const name of ["resource:started", "resource:stop", "resource:closed", "handler:settled", "stream:settled"]) {
            assert(events.filter((event) => event.event === name).length === 1, `${name} must occur exactly once`);
          }
          const cleanup = events.findIndex((event) => event.event === "resource:stop");
          assert(["handler:settled", "stream:settled"].every((name) => events.findIndex((event) => event.event === name) < cleanup), "Cleanup preceded work settlement");
          assert(mode !== "graceful" || !events.some((event) => event.event === "shutdown:timeout-observed"), "Graceful scenario timed out");
        }
        await reuse(httpPort);
        record.portReusable = true;
        const outcomes = await Promise.all(requests);
        record.requests = outcomes;
        if (mode === "graceful") {
          for (const [route, body] of [["slow", "complete"], ["stream", "started\n"]]) {
            const outcome = outcomes.find((result) => result.route === route);
            assert(outcome && outcome.error === undefined && outcome.status === 200 && outcome.body === body,
              `Graceful ${route} response must be HTTP 200 with exact body ${JSON.stringify(body)} and no error: ${JSON.stringify(outcome)}`);
          }
        }
        record.passed = true;
      } catch (error) {
        record.error = String(error);
        throw error;
      } finally {
        if (supervisorTimer) clearTimeout(supervisorTimer);
        controller.abort();
        if (!reaped && child.exitCode === null) {
          record.emergencyCleanup = true;
          child.kill("SIGKILL");
          await child.exited;
        }
        await Promise.all(requests);
        const [stdout, stderr] = await output;
        record.stdout = stdout;
        record.stderr = stderr;
      }
    }
  } finally {
    const summary = JSON.stringify(evidence, null, 2);
    if (evidencePath) await writeFile(evidencePath, `${summary}\n`);
    console.log(`Packed CLI traffic qualification evidence:\n${summary}`);
  }
}
