import assert from "node:assert/strict";

// Execute the very same consumer in Chromium and Bun. Keep all imports
// inside the function so Playwright can serialize it into the page.
async function exercise({ entry, origin, runtime }) {
  const { subscribe, SubscriptionMetrics } = await import(entry);
  const metrics = new SubscriptionMetrics();
  const seen = [];
  let view;
  let snapshots = 0;

  function sample(value) {
    if (
      !value ||
      typeof value.id !== "string" ||
      !Number.isFinite(value.temperature) ||
      !Number.isFinite(value.humidity)
    )
      throw new Error("Invalid Vigie reading");
    return value;
  }

  async function reload(signal) {
    if (++snapshots > 2) throw new Error("Unexpected repeated reload");
    const result = await fetch(origin + "/snapshot", { signal });
    if (!result.ok) throw new Error("Vigie snapshot failed");
    const { cursor, samples } = await result.json();
    if (!Array.isArray(samples) || typeof cursor !== "string" || !cursor)
      throw new Error("Invalid Vigie snapshot");
    view = samples.map(sample);
    return cursor;
  }

  const cursor = await reload();
  const stream = subscribe({
    mode: "resume",
    cursor,
    reload,
    metrics,
    events: ["reading"],
    url(after) {
      const url = new URL("/" + runtime + "/events?v=2", origin);
      url.searchParams.set("after", after);
      return url;
    },
    parse: (_name, data) => sample(JSON.parse(data)),
    onEvent(value) {
      if (metrics.snapshot().active !== 1)
        throw new Error("Expected one active stream");
      seen.push(value);
      view.unshift(value);
      view.length = Math.min(view.length, 20);
      if (seen.length === 3) stream.close();
    },
  });
  await stream.done;
  return { view, seen, snapshots, metrics: metrics.snapshot() };
}

const [, , origin, installedFetch] = process.argv;
let result;
if (installedFetch) {
  result = await exercise({ origin, entry: installedFetch, runtime: "bun" });
} else {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    result = await page.evaluate(exercise, {
      origin,
      entry: origin + "/browser.js",
      runtime: "chromium",
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
assert.equal(result.snapshots, 2);
assert.deepEqual(result.metrics, { active: 0, resumptions: 3, resets: 1 });
console.log(JSON.stringify(result));
