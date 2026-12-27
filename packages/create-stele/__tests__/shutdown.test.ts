import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Application,
  Controller,
  Service,
  RouteGroup,
  type Router,
  ConfigService,
  InMemoryLoggerAdapter,
} from "../../core/index";
import { HttpTransport } from "../../core/transport";
import { renderTemplate } from "../src/template";

const config = new ConfigService({ HOST: "127.0.0.1" });
const settings = { config, logger: new InMemoryLoggerAdapter() };
function gate() {
  return Promise.withResolvers<void>();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("generated shutdown owner", () => {
  it.each(["SIGTERM", "SIGINT"])(
    "withdraws during acquisition on %s",
    async (signal) => {
      const entered = gate(),
        release = gate(),
        stop = vi.fn();
      class Slow extends Service {
        override start() {
          entered.resolve();
          return release.promise;
        }
        override async stop() {
          stop();
        }
      }
      const source = renderTemplate("app-base.ts", {
        projectName: "test",
        pkgManager: "bun",
      });
      const js = new Bun.Transpiler({ loader: "ts" }).transformSync(
        source
          .slice(source.indexOf("export class"))
          .replace("export class", "class"),
      );
      const Generated = new Function(
        "SteleApplication",
        js + "\nreturn Application;",
      )(Application) as new () => Application & {
        shutdown(signal: string): void;
      };
      class App extends Generated {
        override readonly services = [Slow];
      }
      const app = new App();
      const start = vi.spyOn(HttpTransport.prototype, "start");
      const listening = app.listen(0);
      await entered.promise;
      app.shutdown(signal);
      release.resolve();
      await listening;
      await app.stop();
      expect(start).not.toHaveBeenCalled();
      expect(stop).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["base", "module"])(
    "%s coalesces overlapping stops and retries only pending work",
    async (template) => {
      const pending = gate(),
        stopped = vi.fn();
      class S extends Service {
        override async stop() {
          stopped();
        }
      }
      class App extends Application {
        override readonly services = template === "base" ? [] : [S];
      }
      const app = new App(settings);
      await app.start();
      const stop = vi
        .spyOn(HttpTransport.prototype, "stop")
        .mockReturnValueOnce(pending.promise);
      vi.spyOn(HttpTransport.prototype, "hasPendingWork").mockReturnValueOnce(true);
      const first = app.stop();
      expect(app.stop()).toBe(first);
      const rejection = expect(first).rejects.toThrow("HTTP drain incomplete");
      await Promise.resolve();
      pending.reject(new Error("drain"));
      await rejection;
      expect(stopped).not.toHaveBeenCalled();
      await app.stop();
      await app.stop();
      expect(stop).toHaveBeenCalledTimes(2);
      expect(stopped).toHaveBeenCalledTimes(template === "base" ? 0 : 1);
    },
  );

  it.each([true, undefined])(
    "retains resources after a failed drain with pending work %s",
    async (busy) => {
      const released = vi.fn();
      class S extends Service {
        override async stop() {
          released();
        }
      }
      class App extends Application {
        override readonly services = [S];
      }
      const app = new App(settings);
      await app.start();
      const stop = vi
        .spyOn(HttpTransport.prototype, "stop")
        .mockRejectedValue(new Error("unknown"));
      const work = vi
        .spyOn(HttpTransport.prototype, "hasPendingWork")
        .mockReturnValue(busy as boolean);
      await expect(app.stop()).rejects.toThrow("HTTP drain incomplete");
      await expect(app.stop()).rejects.toThrow("HTTP drain incomplete");
      expect(released).not.toHaveBeenCalled();
      stop.mockRestore();
      work.mockRestore();
      await app.stop();
      expect(released).toHaveBeenCalledOnce();
    },
  );

  it("keeps a module alive after a real handler drain timeout and finalizes once after raw settlement", async () => {
    const entered = gate(),
      release = gate(),
      finished = gate();
    const stopped = vi.fn();
    let aliveAtSettlement = false;
    class S extends Service {
      override async stop() {
        stopped();
      }
    }
    class Slow extends Controller {
      async run() {
        entered.resolve();
        await release.promise;
        aliveAtSettlement = stopped.mock.calls.length === 0;
        finished.resolve();
        return new Response(null);
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/slow", Slow, "run");
      }
    }
    class App extends Application {
      override readonly services = [S];
      override readonly groups = [Routes];
    }
    const app = new App({ ...settings, shutdownTimeoutMs: 30 });
    await app.listen(0);
    const request = fetch("http://127.0.0.1:" + app.port + "/slow").catch(
      () => undefined,
    );
    try {
      await entered.promise;
      await expect(app.stop()).rejects.toBeInstanceOf(AggregateError);
      expect(app.hasPendingWork()).toBe(true);
      await expect(app.stop()).rejects.toBeInstanceOf(AggregateError);
      expect(stopped).not.toHaveBeenCalled();
      release.resolve();
      await finished.promise;
      await vi.waitFor(() => expect(app.hasPendingWork()).toBe(false));
      expect(aliveAtSettlement).toBe(true);
      await app.stop();
      await app.stop();
      expect(stopped).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      await request;
      await app.stop();
    }
  });

  it("retains both HTTP and resource errors when HTTP is explicitly quiescent", async () => {
    const http = new Error("listener failure"),
      resource = new Error("resource failure");
    class S extends Service {
      override async stop() {
        throw resource;
      }
    }
    class App extends Application {
      override readonly services = [S];
    }
    const app = new App(settings);
    await app.start();
    vi.spyOn(HttpTransport.prototype, "stop").mockRejectedValueOnce(http);
    await expect(app.stop()).rejects.toMatchObject({
      errors: [http, { errors: [resource] }],
    });
  });

  it.each([false, true])(
    "guards pending cleanup and reports late rejection=%s",
    async (failsLate) => {
      vi.useFakeTimers();
      const cleanup = gate(),
        late = new Error("late cleanup"),
        stopped = vi.fn();
      class S extends Service {
        override stop() {
          stopped();
          return cleanup.promise;
        }
      }
      class App extends Application {
        override readonly services = [S];
      }
      const app = new App(settings);
      await app.start();
      const failure = expect(app.stop()).rejects.toThrow(
        "Module cleanup incomplete",
      );
      await vi.advanceTimersByTimeAsync(3000);
      await failure;
      expect(app.hasPendingWork()).toBe(true);
      await expect(app.stop()).rejects.toThrow("Module cleanup incomplete");
      if (failsLate) cleanup.reject(late);
      else cleanup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      if (failsLate)
        await expect(app.stop()).rejects.toMatchObject({
          errors: [{ errors: [late] }],
        });
      await app.stop();
      expect(stopped).toHaveBeenCalledOnce();
    },
  );

  it.each(["base", "module", "hexagonal"])(
    "%s delegates signals to the application without forcing exit",
    (template) => {
      const source = renderTemplate("app-" + template + ".ts", {
        projectName: "test",
        pkgManager: "bun",
      });
      expect(source).toContain("this.stop()");
      expect(source).toContain("process.exitCode = 1");
      expect(source).toContain("console.error(");
      expect(source).not.toContain("process.exit(");
    },
  );
});
