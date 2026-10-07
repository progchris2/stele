import { createApplicationComposition } from "../../composition/application.composition";
import type { Application } from "../../composition/types";
import { Kernel, trackResponseWork } from "../../kernel";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";

const [routes, port, mode] = process.argv.slice(2);
const emit = (event: string) => process.send?.(event);
let release!: () => void;
const released = new Promise<void>((resolve) => { release = resolve; });
process.on("message", (message) => { if (message === "release") release(); });
let timer: ReturnType<typeof setInterval> | undefined;
const service = { closed: false };
let resourceClosed = false;

async function waitForWork(signal: AbortSignal, label: string) {
  emit(`${label}:entered`);
  if (mode === "deadline") {
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => { emit(`${label}:aborted`); resolve(); }, { once: true });
    });
  } else {
    await released;
  }
  if (service.closed || resourceClosed) throw new Error("Dependencies closed before work settled");
  emit(`${label}:finished`);
}

const container = createApplicationComposition({
  configService: new ConfigService({ HOST: "127.0.0.1", PORT: port!, METRICS_PORT: "0", ROUTES_FILE: routes! }),
  logger: new Logger(new InMemoryLoggerAdapter("error")),
  serverFactory: (options) => new Kernel({ ...options, shutdownTimeoutMs: mode === "deadline" ? 250 : 4_000 }),
  additionalModules: [{
    name: "signal-traffic",
    getResources: () => [{
      name: "heartbeat",
      start: async () => { timer = setInterval(() => {}, 100); emit("resource:started"); },
      stop: async () => { clearInterval(timer); resourceClosed = true; emit("resource:closed"); },
    }],
    getRouteHandlers: async () => {
      await container.resolve("ownedService");
      return {
        slow: async (request) => {
          await waitForWork(request.signal, "slow");
          return mode === "deadline" ? new Response(null, { status: 204 }) : new Response("slow-complete");
        },
        stream: (request) => {
          let controller!: ReadableStreamDefaultController<Uint8Array>;
          const response = new Response(new ReadableStream<Uint8Array>({
            start(value) { controller = value; value.enqueue(new TextEncoder().encode("stream-start\n")); },
          }));
          const work = waitForWork(request.signal, "stream").then(() => {
            try {
              controller.enqueue(new TextEncoder().encode("stream-complete\n"));
              controller.close();
            } catch (error) {
              if (mode !== "deadline") throw error;
            }
          });
          trackResponseWork(response, work);
          return response;
        },
      };
    },
  }],
});
container.register("ownedService", () => service, {
  dispose: () => { service.closed = true; emit("DI:closed"); },
});
const app = await container.resolve<Application>("application");
let stopping: Promise<void> | undefined;
function handleSignal(signal: string) {
  emit(`signal:${signal}`);
  stopping ??= (async () => {
    try {
      await app.stop();
    } catch (error) {
      if (mode !== "deadline") throw error;
      emit("drain:deadline");
      // Cancellation is cooperative here. Retry only after the actual tracked work settles.
      await app.stop();
    }
    emit("shutdown:complete");
    process.disconnect?.();
  })();
  void stopping.catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
    process.disconnect?.();
  });
}
process.once("SIGTERM", () => handleSignal("SIGTERM"));
process.once("SIGINT", () => handleSignal("SIGINT"));
await app.start();
emit("ready");
