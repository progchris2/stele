import assert from "node:assert/strict";
import { Application } from "./src/Application.ts";

class Pilot {
  app = new Application();
  constructor(kind) {
    this.kind = kind;
  }

  async run() {
    await this.app.listen(0);
    try {
      const url = "http://127.0.0.1:" + this.app.port;
      const first = await fetch(url);
      const html = await first.text();
      assert.equal(first.status, 200);
      assert.ok(
        html.includes(this.kind === "twig" ? "Field notes" : 'data-page="app"'),
      );
      assert.equal(first.headers.getSetCookie().length, 2);
      const cookies = first.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
      const denied = await fetch(url, {
        method: "POST",
        headers: { Cookie: cookies },
        body: new URLSearchParams({ _token: "wrong" }),
      });
      assert.equal(denied.status, 403);
      await denied.text();
      const script = html.match(
        /<script type="module" src="(\/assets\/[^"]+)"/,
      )[1];
      assert.equal((await fetch(url + script)).status, 200);
      assert.equal(
        (await fetch(url + "/assets/not-in-manifest.js")).status,
        404,
      );
      if (!process.argv.includes("--bench")) return;
      const version =
        this.kind === "twig"
          ? ""
          : JSON.parse(html.match(/data-page="app">(.+?)<\/script>/)[1])
              .version;
      const latencies = [];
      const start = performance.now();
      await Promise.all(
        Array.from({ length: 12 }, async () => {
          for (let i = 0; i < 100; i++) {
            const then = performance.now();
            const json = this.kind !== "twig" && i % 2 === 0;
            const response = await fetch(url, {
              headers: {
                Cookie: cookies,
                ...(json
                  ? { "X-Inertia": "true", "X-Inertia-Version": version }
                  : {}),
              },
            });
            assert.equal(response.status, 200);
            if (json) assert.equal((await response.json()).component, "Agenda");
            else assert.match(await response.text(), /^<!doctype html>/);
            latencies.push(performance.now() - then);
          }
        }),
      );
      const elapsed = performance.now() - start;
      latencies.sort((a, b) => a - b);
      console.log(
        "BENCH",
        this.kind,
        latencies.length,
        Math.round((1000 * latencies.length) / elapsed),
        "req/s, p95",
        latencies[Math.floor(0.95 * latencies.length)].toFixed(2),
        "ms",
      );
    } finally {
      await this.app.stop();
    }
  }
}

await new Pilot(process.argv[2]).run();
