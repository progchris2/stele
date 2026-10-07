import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

async function bounded<T>(operation: Promise<T>, label: string, timeout = 5_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Deadline: ${label}`)), timeout);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

async function availablePort(): Promise<number> {
  return bounded(new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      socket.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === "string") reject(new Error("Missing port"));
        else resolve(address.port);
      });
    });
  }), "allocate port");
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  for (const mode of ["graceful", "deadline"] as const) {
    it(`${signal} drains real slow handler and stream traffic (${mode}) and releases owned resources`, async () => {
      const dir = await mkdtemp(join(tmpdir(), "stele-signal-"));
      const clients = new AbortController();
      let child: ReturnType<typeof Bun.spawn> | undefined;
      let stderr: Promise<string> | undefined;
      const events: string[] = [];
      const waiters = new Map<string, () => void>();
      const event = (name: string) => bounded(new Promise<void>((resolve) => {
        if (events.includes(name)) resolve();
        else waiters.set(name, resolve);
      }), `child event ${name}; received ${events.join(", ")}`);
      try {
        const port = await availablePort();
        const routes = join(dir, "routes.yml");
        await writeFile(routes, "routes:\n  - method: GET\n    path: /slow\n    handlerKey: slow\n  - method: GET\n    path: /stream\n    handlerKey: stream\n");
        child = Bun.spawn([process.execPath, join(import.meta.dirname, "fixtures/signal-traffic.ts"), routes, String(port), mode], {
          stdout: "ignore", stderr: "pipe", stdin: "ignore",
          ipc(message) {
            if (typeof message !== "string") return;
            events.push(message);
            waiters.get(message)?.();
            waiters.delete(message);
          },
        });
        if (!child.stderr || typeof child.stderr === "number") throw new Error("Expected piped child stderr");
                stderr = new Response(child.stderr).text();
        let exited = false;
        void child.exited.then(() => { exited = true; });
        await event("ready");
        const url = `http://127.0.0.1:${port}`;
        // Install rejection observers immediately, including the body read, for forced-close cases.
        const slow = fetch(`${url}/slow`, { signal: clients.signal }).then((response) => response.text()).then(
          (body) => ({ body }), (error: unknown) => ({ error }),
        );
        const stream = await bounded(fetch(`${url}/stream`, { signal: clients.signal }), "stream headers");
        const reader = stream.body!.getReader();
        const first = await bounded(reader.read(), "first stream chunk");
        expect(new TextDecoder().decode(first.value)).toBe("stream-start\n");
        const rest = (async () => {
          let body = "";
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) return { body };
            body += new TextDecoder().decode(chunk.value);
          }
        })().catch((error: unknown) => ({ error }));
        await Promise.all([event("slow:entered"), event("stream:entered")]);
        child.kill(signal);
        await event(`signal:${signal}`);
        if (mode === "graceful") {
          await Bun.sleep(100);
          expect(exited).toBe(false);
          expect(events).not.toContain("slow:finished");
          expect(events).not.toContain("stream:finished");
          expect(events).not.toContain("resource:closed");
          expect(events).not.toContain("DI:closed");
          child.send("release");
          expect(await bounded(slow, "slow response")).toEqual({ body: "slow-complete" });
          expect(await bounded(rest, "stream completion")).toEqual({ body: "stream-complete\n" });
        } else {
          await Promise.all([event("slow:aborted"), event("stream:aborted"), event("drain:deadline")]);
          await bounded(Promise.all([slow, rest]), "forced transport closure");
        }
        await event("shutdown:complete");
        expect(await bounded(child.exited, "natural child exit")).toBe(0);
        expect(await bounded(stderr, "child stderr")).toBe("");
        for (const label of ["slow:finished", "stream:finished", "resource:closed", "DI:closed", "shutdown:complete"]) {
          expect(events.filter((value) => value === label)).toHaveLength(1);
        }
        expect(events.indexOf("resource:closed")).toBeGreaterThan(events.indexOf("slow:finished"));
        expect(events.indexOf("resource:closed")).toBeGreaterThan(events.indexOf("stream:finished"));
        expect(events.indexOf("DI:closed")).toBeGreaterThan(events.indexOf("resource:closed"));
        const probe = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("rebound") });
        try {
          expect(await bounded(fetch(url).then((response) => response.text()), "rebound HTTP")).toBe("rebound");
        } finally { await bounded(Promise.resolve(probe.stop(true)), "probe stop"); }
      } finally {
        clients.abort();
        try {
          if (child && child.exitCode === null) {
            child.kill("SIGKILL");
            await bounded(child.exited, "forced child cleanup", 2_000);
          }
          if (stderr) await bounded(stderr, "stderr cleanup", 2_000);
        } finally { await rm(dir, { recursive: true, force: true }); }
      }
    }, 15_000);
  }
}
