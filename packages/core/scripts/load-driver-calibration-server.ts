import config from "./load-driver-calibration-config.freeze.json";
const payload = "x".repeat(config.payloadBytes);
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/health") return Response.json({ pid: process.pid, rss: process.memoryUsage().rss, cpu: process.cpuUsage() });
  if (path !== "/control") return new Response("not found", { status: 404 });
  const start = performance.now();
  await Bun.sleep(config.serverDelayMs);
  return new Response(payload, { headers: { "content-type": "application/octet-stream", "x-control-handler-ms": String(performance.now()-start) } });
} });
console.log(JSON.stringify({ port: server.port, pid: process.pid }));
process.on("SIGTERM", () => { server.stop(true); process.exit(0); });
