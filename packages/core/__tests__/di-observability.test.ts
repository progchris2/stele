import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  InMemoryLoggerAdapter,
  Logger,
  Metrics,
  RouteGroup,
  Router,
  Service,
  value,
  type Inject,
} from "../index";

describe("DI-03 injectable Logger and Metrics", () => {
  it("injects the application Logger and Metrics via static inject", async () => {
    const adapter = new InMemoryLoggerAdapter("info");

    class TelemetryService extends Service {
      static inject = [Logger, Metrics] as const satisfies Inject<
        typeof TelemetryService
      >;
      constructor(
        readonly logger: Logger,
        readonly metrics: Metrics,
      ) {
        super();
      }
      record() {
        this.logger.info("custom_event");
        this.metrics.quotaRejected += 1;
      }
    }

    class TelemetryController extends Controller {
      static inject = [TelemetryService] as const satisfies Inject<
        typeof TelemetryController
      >;
      constructor(private readonly telemetry: TelemetryService) {
        super();
      }
      hit() {
        this.telemetry.record();
        return Response.json({ ok: true });
      }
    }

    class TelemetryRoutes extends RouteGroup {
      register(router: Router) {
        router.get("/hit", TelemetryController, "hit");
      }
    }

    class App extends Application {
      override readonly services = [TelemetryService];
      override readonly groups = [TelemetryRoutes];
    }

    const app = new App({ logger: adapter });
    await app.start();
    try {
      const response = await app.fetch(new Request("http://localhost/hit"));
      expect(response.status).toBe(200);
      expect(adapter.entries.some((e) => e.message === "custom_event")).toBe(
        true,
      );
      expect(app.metrics).toContain("stele_quota_rejected_total 1");
    } finally {
      await app.stop();
    }
  });

  it("allows overriding Logger and Metrics via providers in tests", async () => {
    const customAdapter = new InMemoryLoggerAdapter("info");
    const customLogger = new Logger(customAdapter);
    const customMetrics = new Metrics();

    class Consumer extends Service {
      static inject = [Logger, Metrics] as const satisfies Inject<
        typeof Consumer
      >;
      constructor(
        readonly logger: Logger,
        readonly metrics: Metrics,
      ) {
        super();
      }
      override async start() {
        this.logger.info("overridden_logger_used");
        this.metrics.active = 7;
      }
    }

    class App extends Application {
      override readonly providers = [
        value(Logger, customLogger),
        value(Metrics, customMetrics),
      ];
      override readonly services = [Consumer];
    }

    const app = new App();
    await app.start();
    try {
      expect(
        customAdapter.entries.some((e) => e.message === "overridden_logger_used"),
      ).toBe(true);
      expect(customMetrics.active).toBe(7);
      expect(app.metrics).toContain("stele_http_active 0");
    } finally {
      await app.stop();
    }
  });
});
