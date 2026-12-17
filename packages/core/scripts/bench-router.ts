import { Router } from "../router/router";

// Local diagnostic, separate from the frozen PERF-01 campaigns.
async function medianMicros(router: Router, path: string, expected: number) {
  const request = new Request("http://local" + path);
  const batch = async (count: number) => {
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      const result = await router.handleRequest(request);
      if (result.status !== expected)
        throw new Error("Unexpected route result");
    }
    return ((performance.now() - start) * 1000) / count;
  };
  await batch(100);
  const samples = [];
  for (let i = 0; i < 5; i++) samples.push(await batch(1000));
  return Number(samples.sort((a, b) => a - b)[2]!.toFixed(2));
}

const results = [];
for (const count of [10, 100, 500, 1000]) {
  const routes = Array.from({ length: count }, (_, i) => ({
    method: "GET",
    path: "/items/" + i,
    handle: () => new Response(null),
  }));
  const start = performance.now();
  const router = new Router(routes);
  const buildMs = Number((performance.now() - start).toFixed(2));
  const hitUs = await medianMicros(router, "/items/" + (count - 1), 200);
  const missUs = await medianMicros(router, "/missing", 404);
  router.addRoute("GET", "/items/:id", () => new Response(null));
  const dynamicUs = await medianMicros(router, "/items/example", 200);
  results.push({ count, buildMs, hitUs, missUs, dynamicUs });
}
console.table(results);
