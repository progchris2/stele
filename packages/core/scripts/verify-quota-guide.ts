import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { RedisFixture } from "./pilot-runtime";

// Run the actual published-core guide on an isolated Redis database.
// No developer connection strings or application data are used.
class QuotaGuide {
  private readonly redis = new RedisFixture();
  private readonly root = resolve(import.meta.dir, "../../../apps/playground");

  async verify() {
    const guide = await readFile(
      resolve(this.root, "../website/src/content/docs/configuration.md"),
      "utf8",
    );
    const examples = Array.from(
      guide.matchAll(/^```ts\n([\s\S]*?)^```/gm),
      (match) => match[1]!,
    );
    const shared = examples.filter((code) =>
      code.includes("extends QuotaStore"),
    );
    assert.equal(shared.length, 1, "Expected exactly one Redis example");
    const dir = await mkdtemp(join(this.root, ".examples-"));
    try {
      const file = join(dir, "quota.ts");
      await writeFile(
        file,
        shared[0]! +
          `
import assert from "node:assert/strict";

const first = new BooksApi();
const second = new BooksApi();
try {
  await first.listen(0);
  await second.listen(0);
  for (const [server, expected] of [[first, 200], [second, 200], [first, 429]] as const) {
    const result = await fetch("http://127.0.0.1:" + server.port + "/health/live");
    await result.text();
    assert.equal(result.status, expected);
    if (expected === 429) {
      const delay = Number(result.headers.get("retry-after"));
      assert.ok(delay > 0 && delay <= 60);
    }
  }
} finally {
  await Promise.all([first.stop(), second.stop()]);
}
`,
      );
      const url = await this.redis.start();
      execFileSync(process.execPath, [file], {
        cwd: this.root,
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          METRICS_PORT: "0",
          REDIS_URL: url,
        },
        stdio: "inherit",
        timeout: 20_000,
      });
      console.log(
        "Quota guide verified against two listeners and an isolated Redis counter",
      );
    } finally {
      try {
        await this.redis.stop();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
}

await new QuotaGuide().verify();
