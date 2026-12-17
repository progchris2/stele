import { Kernel } from "../kernel";
import { ConfigService } from "../services/config.service";
import { HealthModule } from "../modules/health-module";
import { Logger, PinoLoggerAdapter } from "../services/logger";
import { Metrics } from "../services/metrics-registry";
import { Admission, expectedResponseBody, sleep } from "./performance-helpers";
import { BoundedLogSummary } from "./performance-log-summary";
const metrics = new Metrics();
const cap = new Admission(32);
let mode = "healthy", handlerActive = 0, handlerMax = 0;
const logs = new BoundedLogSummary();
const logger = new Logger(new PinoLoggerAdapter({ safe: true, pretty: false, destination: {
  write(chunk: string) { logs.write(chunk); },
} }));
const health = new HealthModule({ probeCacheMs: 0, isReady: () => mode === "healthy" });
const kernel = new Kernel({ metrics, routesFilePaths: [import.meta.dir + "/performance-routes.json"], shutdownTimeoutMs: 1000,
  configService: new ConfigService({ HOST: "127.0.0.1", PORT: process.argv[2], MAX_REQUEST_BODY_BYTES: "2048", METRICS_PORT: "0" }), logger,
  routeHandlers: { ...await health.getRouteHandlers(),
    "perf.control": async req => { const value = await req.text(); if (!["healthy", "cut", "slow"].includes(value)) return new Response(null, {status:400}); mode = value; cap.max = cap.active; handlerMax = handlerActive; return new Response("ok"); },
    "perf.sample": () => {
          const at = performance.now(), cpu = process.cpuUsage(), logSummary = logs.snapshot();
          return Response.json({ at, cpu, rss: process.memoryUsage().rss, activeHTTP: metrics.active, handlerActive, handlerMax, rawDependency: cap.active, rawMax: cap.max, logRows: logSummary.rows, logBytes: logSummary.bytes, logSummary, mode });
        },
    "perf.work": async req => {
      handlerActive++; handlerMax = Math.max(handlerMax, handlerActive);
      try {
        try { await req.json(); } catch { return new Response(null, {status:400}); }
        if (mode === "cut") return new Response(null, {status:503});
        const delay = mode === "slow" ? 100 : 2;
        const raw = cap.retain(async () => { await sleep(delay); });
        if (!raw) return new Response(null, {status:429});
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const settled = await Promise.race([raw.then(() => true), new Promise<boolean>(r => { timer = setTimeout(() => r(false), 20); })]);
          return new Response(settled ? expectedResponseBody : null, {status: settled ? 200 : 504});
        } finally { clearTimeout(timer); }
      } finally { handlerActive--; }
    },
  },
});
await kernel.start();
console.log(JSON.stringify({started:true,pid:process.pid}));
process.on("SIGTERM", () => { void kernel.stop().then(() => process.exit(0), e => { console.error(e); process.exit(1); }); });
