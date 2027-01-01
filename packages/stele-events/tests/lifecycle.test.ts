import { expect, it } from "vitest";
import {
  Application,
  Controller,
  InMemoryLoggerAdapter,
  RouteGroup,
  Service,
  type Router,
} from "stele-core";
import { event, LocalEvents } from "stele-events";

const message = event("message", String);
const request = () => new Request("http://local/messages", { method: "POST" });

class Publisher extends Controller {
  static readonly inject = [LocalEvents];
  constructor(private readonly events: LocalEvents) {
    super();
  }
  async publish() {
    await this.events.publish(message, "from HTTP");
    return new Response(null, { status: 204 });
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/messages", Publisher, "publish");
  }
}

function application(
  onMessage: () => void | Promise<void>,
  onStart?: (events: LocalEvents) => void,
) {
  class Subscriber extends Service {
    static readonly inject = [LocalEvents];
    private remove?: () => void;
    constructor(private readonly events: LocalEvents) {
      super();
    }
    override async start() {
      this.remove = this.events.subscribe(message, onMessage);
      onStart?.(this.events);
    }
    override async stop() {
      this.remove?.();
    }
  }
  class App extends Application {
    override readonly services = [Subscriber];
    override readonly groups = [Routes];
  }
  return new App({ logger: new InMemoryLoggerAdapter() });
}

it("isolates applications and restarts once", async () => {
  let starts = 0;
  let hitsA = 0;
  let hitsB = 0;
  const started = () => {
    starts++;
  };
  const a = application(() => {
    hitsA++;
  }, started);
  const b = application(() => {
    hitsB++;
  }, started);
  await Promise.all([a.inspect(), b.inspect()]);
  expect(starts).toBe(0);
  try {
    await Promise.all([a.start(), b.start()]);
    expect(starts).toBe(2);
    expect((await a.fetch(request())).status).toBe(204);
    expect([hitsA, hitsB]).toEqual([1, 0]);
    await a.stop();
    await a.start();
    expect((await a.fetch(request())).status).toBe(204);
    expect([hitsA, hitsB]).toEqual([2, 0]);
    expect((await b.fetch(request())).status).toBe(204);
    expect([hitsA, hitsB]).toEqual([2, 1]);
    expect(starts).toBe(3);
  } finally {
    await Promise.all([a.stop(), b.stop()]);
  }
});

it("closes subscriptions after a startup failure and starts cleanly", async () => {
  let hits = 0;
  const instances: LocalEvents[] = [];
  const failure = new Error("subscriber startup failed");
  const app = application(
    () => {
      hits++;
    },
    (events) => {
      instances.push(events);
      if (instances.length === 1) throw failure;
    },
  );
  try {
    await expect(app.start()).rejects.toBe(failure);
    const [failed] = instances;
    expect(failed).toBeInstanceOf(LocalEvents);
    await expect(failed!.publish(message, "after rollback")).rejects.toThrow();
    expect(hits).toBe(0);
    await app.start();
    expect((await app.fetch(request())).status).toBe(204);
    expect(hits).toBe(1);
  } finally {
    await app.stop();
  }
});

it.each(["success", "failure"])(
  "drains accepted publications and rejects new work (%s)",
  async (outcome) => {
    const events = new LocalEvents();
    await events.start();
    const gate = Promise.withResolvers<void>();
    const cause = new Error("subscriber failed");
    events.subscribe(message, async (value) => {
      if (value !== "accepted") return;
      await gate.promise;
      if (outcome === "failure") throw cause;
    });
    const publication = events.publish(message, "accepted");
    let stopped = 0;
    const stops = [events.stop(), events.stop()].map((stop) =>
      stop.then(() => {
        stopped++;
      }),
    );
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(0);
      await expect(events.publish(message, "late")).rejects.toThrow();
      expect(() => events.subscribe(message, () => {})).toThrow();
    } finally {
      gate.resolve();
      if (outcome === "failure") {
        await expect(publication).rejects.toMatchObject({ errors: [cause] });
      } else {
        await publication;
      }
      await Promise.all(stops);
    }
    expect(stopped).toBe(2);
    await expect(events.publish(message, "stopped")).rejects.toThrow();
  },
);

it("finishes an accepted fetch during application shutdown without a listener", async () => {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let delivered = 0;
  const app = application(async () => {
    entered.resolve();
    await gate.promise;
    delivered++;
  });
  await app.start();
  try {
    expect(app.port).toBeUndefined();
    const response = app.fetch(request());
    await entered.promise;
    let stopped = false;
    const stop = app.stop().then(() => {
      stopped = true;
    });
    try {
      await expect(app.fetch(request())).rejects.toThrow();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).toBe(false);
      expect(delivered).toBe(0);
    } finally {
      gate.resolve();
    }
    expect((await response).status).toBe(204);
    await stop;
    expect(delivered).toBe(1);
    expect(app.hasPendingWork()).toBe(false);
  } finally {
    gate.resolve();
    await app.stop();
  }
});
