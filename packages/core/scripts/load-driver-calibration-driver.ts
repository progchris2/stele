import config from "./load-driver-calibration-config.freeze.json";
import { abortRequest, fullBodyRequest } from "./load-driver-calibration-request";
import { Scheduler, distribution, type Offer, type Policy } from "./load-driver-calibration-scheduler";
const base = process.argv[2]!;
const trial = Number(process.argv[3]);
const watchdog = setTimeout(() => process.exit(2), config.driverTimeoutMs);
const phases = [];
try {
  for (const stallMs of config.stallsMs) {
    const origin = performance.now(), cpu = process.cpuUsage();
    const now = () => performance.now()-origin;
    const resources: unknown[] = [], controlLatency: number[] = [];
    const controllers = new Map<string, AbortController>();
    const tasks = new Set<Promise<void>>();
    let stalled = false;
    let artificialEventLoopStall: null | { requestedMs: number; startedMs: number; observedMs: number } = null;
    const schedulers = config.policies.map(policy => {
      let scheduler: Scheduler;
      const dispatch = (row: Offer) => {
        const key = `${policy}:${row.id}`, controller = new AbortController(); controllers.set(key, controller);
        const task = (async () => {
          const result = await fullBodyRequest(base+"/control", controller, row.scheduledMs+config.deadlineMs, now, config.payloadBytes);
          if (result.handlerMs !== undefined) controlLatency.push(result.handlerMs);
          controllers.delete(key); scheduler.complete(row.id, result);
        })();
        tasks.add(task); void task.finally(() => tasks.delete(task));
      };
      scheduler = new Scheduler(policy as Policy, config.durationMs, config.rate, config.queueCap, config.inflightCap, config.deadlineMs, dispatch);
      return scheduler;
    });
    let nextSample = 0;
    while (now() < config.durationMs) {
      if (!stalled && now() >= config.stallAtMs) {
        stalled = true;
        if (stallMs) {
          const startedMs = now(), start = performance.now();
          while (performance.now()-start < stallMs) { /* intentional reproducible busy-loop */ }
          artificialEventLoopStall = { requestedMs: stallMs, startedMs, observedMs: performance.now()-start };
        }
      }
      const clock = now();
      for (const scheduler of schedulers) scheduler.tick(clock, now);
      if (clock >= nextSample) {
        resources.push({ atMs: clock, rss: process.memoryUsage().rss, cpu: process.cpuUsage() }); nextSample += 250;
      }
      await Bun.sleep(1);
    }
    for (const scheduler of schedulers) scheduler.close();
    const cutMs = now();
    while (tasks.size || schedulers.some(s => s.queue.length)) {
      if (now() >= config.durationMs+config.tailMs) break;
      for (const scheduler of schedulers) scheduler.pump(now());
      await Bun.sleep(1);
    }
    for (const scheduler of schedulers) scheduler.cleanup(now());
    for (const controller of controllers.values()) abortRequest(controller, "tail-abort");
    await Promise.all(tasks);
    const ownership = { pendingRequestControllers: controllers.size, pendingRequestTasks: tasks.size, queuedOffers: schedulers.reduce((sum, scheduler) => sum + scheduler.queue.length, 0), activeOffers: schedulers.reduce((sum, scheduler) => sum + scheduler.active.size, 0) };
    const healthStart = performance.now();
    const health = await fetch(base+"/health", { signal: AbortSignal.timeout(500) });
    const server = await health.json(); const healthMs = performance.now()-healthStart;
    const delta = process.cpuUsage(cpu);
    for (const scheduler of schedulers) phases.push({ trial, driverPid: process.pid, policy: scheduler.policy, stallMs, artificialEventLoopStall, offerWindowMs: config.durationMs, actualCutMs: cutMs, endIncludingTailMs: now(), counts: scheduler.counts(), outcomes: Object.fromEntries([...new Set(scheduler.rows.map(r=>r.outcome))].map(outcome=>[outcome, scheduler.rows.filter(r=>r.outcome===outcome).length])), bodyMetrics: scheduler.bodyMetrics(), queueWait: distribution(scheduler.rows.flatMap(r=>r.queueWaitMs === undefined ? [] : [r.queueWaitMs])), controlServerHandlerLatency: distribution(controlLatency), healthMs, server, driverCPU: { ...delta, percentOneCore: (delta.user+delta.system)/(now()*1000)*100 }, resources, ownership, rawLatencySamples: scheduler.rows });
  }
  console.log(JSON.stringify({ trial, driverPid: process.pid, phases }));
} finally { clearTimeout(watchdog); }
