import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpus } from "node:os";
import { createInterface } from "node:readline";
import manifest from "./package.json";
import core from "../../packages/core/package.json";

class Comparison {
  private readonly names = ["stele", "hono", "nest"] as const;
  private readonly clients = 16;
  private readonly warmup = 500;
  private readonly measured = 12000;

  private async sample(port: number, iterations: number) {
    const times: number[] = [];
    const start = performance.now();
    const workers = Array.from({ length: this.clients }, async (_, client) => {
      for (let n = 0; n < iterations; n++) {
        const id = String((n + client) % 1000);
        const t = performance.now();
        const response = await fetch(
          "http://127.0.0.1:" + port + "/users/" + id,
          {
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          },
        );
        const body = await response.text();
        times.push(performance.now() - t);
        assert.equal(response.status, 200);
        assert.match(
          response.headers.get("content-type") ?? "",
          /^application\/json\b/,
        );
        assert.equal(body, JSON.stringify({ id }));
      }
    });
    await Promise.all(workers);
    const elapsedMs = performance.now() - start;
    assert.equal(times.length, this.clients * iterations);
    times.sort((a, b) => a - b);
    const percentile = (fraction: number) =>
      Number(times[Math.ceil(times.length * fraction) - 1].toFixed(3));
    return {
      requests: times.length,
      rps: Math.round((1000 * times.length) / elapsedMs),
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    };
  }

  private async trial(name: string) {
    const child = spawn(process.execPath, [name + ".ts"], {
      cwd: import.meta.dir,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: "0",
        NODE_ENV: "production",
        LOG_LEVEL: "error",
      },
    });
    const exit = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      const first = await Promise.race([
        once(lines, "line"),
        exit.then(() => {
          throw new Error(name + " failed to start");
        }),
      ]);
      clearTimeout(timeout);
      const port = Number(first[0]);
      assert.ok(
        Number.isInteger(port) && port > 0 && port <= 65535,
        name + " invalid port",
      );
      await this.sample(port, this.warmup);
      return await this.sample(port, this.measured);
    } finally {
      clearTimeout(timeout);
      lines.close();
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exit;
      clearTimeout(kill);
    }
  }

  async run() {
    const runs: ({ name: string; round: number } & Awaited<
      ReturnType<Comparison["trial"]>
    >)[] = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < this.names.length; i++) {
        const name = this.names[(round + i) % this.names.length];
        const stats = await this.trial(name);
        console.error(name, round + 1, stats.rps);
        runs.push({ round: round + 1, name, ...stats });
      }
    }
    const median = (values: number[]) => values.sort((a, b) => a - b)[1];
    const summary = this.names.map((name) => {
      const results = runs.filter((r) => r.name === name);
      return {
        name,
        rps: median(results.map((r) => r.rps)),
        p95: median(results.map((r) => r.p95)),
      };
    });
    console.log(
      JSON.stringify(
        {
          date: new Date().toISOString().slice(0, 10),
          bun: Bun.version,
          platform: process.platform,
          arch: process.arch,
          cpu: cpus()[0]?.model,
          versions: {
            stele: core.version,
            hono: manifest.dependencies.hono,
            nest: manifest.dependencies["@nestjs/core"],
          },
          clients: this.clients,
          warmupPerClient: this.warmup,
          measuredPerClient: this.measured,
          summary,
          runs,
        },
        null,
        2,
      ),
    );
  }
}
await new Comparison().run();
