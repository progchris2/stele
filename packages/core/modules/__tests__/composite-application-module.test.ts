import { describe, expect, it, vi } from "vitest";
import type { ApplicationModule } from "@stele/modules/application-module";
import { CompositeApplicationModule } from "@stele/modules/composite-application-module";
import type { LifecycleResource } from "@stele/resources/lifecycle";

function resource(name: string, calls: string[]): LifecycleResource {
  return {
    name,
    start: vi.fn(async () => {
      calls.push(`start:${name}`);
    }),
    stop: vi.fn(async () => {
      calls.push(`stop:${name}`);
    }),
  };
}

function applicationModule(
  name: string,
  resources: LifecycleResource[] = [],
): ApplicationModule {
  return {
    name,
    getRouteHandlers: async () => ({
      [`${name}.handle`]: () => Response.json({ module: name }),
    }),
    getResources: () => resources,
  };
}

describe("CompositeApplicationModule", () => {
  it("merges handlers from child modules", async () => {
    const composite = new CompositeApplicationModule([
      applicationModule("chat"),
      applicationModule("users"),
    ]);

    expect(Object.keys(await composite.getRouteHandlers())).toEqual([
      "chat.handle",
      "users.handle",
    ]);
  });

  it("rejects duplicate handler keys", async () => {
    const duplicate: ApplicationModule = {
      name: "duplicate",
      getRouteHandlers: async () => ({
        "chat.handle": () => Response.json({}),
      }),
      getResources: () => [],
    };
    const composite = new CompositeApplicationModule([
      applicationModule("chat"),
      duplicate,
    ]);

    await expect(composite.getRouteHandlers()).rejects.toThrow(
      'Duplicate route handler key "chat.handle" from module "duplicate"',
    );
  });

  it("rolls back resources already started when startup fails", async () => {
    const calls: string[] = [];
    const database = resource("database", calls);
    const redis: LifecycleResource = {
      name: "redis",
      start: vi.fn(async () => {
        calls.push("start:redis");
        throw new Error("redis unavailable");
      }),
      stop: vi.fn(async () => {
        calls.push("stop:redis");
      }),
    };
    const composite = new CompositeApplicationModule([
      applicationModule("chat", [database, redis]),
    ]);

    await expect(composite.start()).rejects.toThrow("redis unavailable");
    expect(calls).toEqual([
      "start:database",
      "start:redis",
      "stop:redis",
      "stop:database",
    ]);
  });

  it("preserves startup and rollback errors and still stops earlier resources", async () => {
    const calls: string[] = [];
    const original = new Error("start failed");
    const cleanup = new Error("stop failed");
    const failing = resource("failing", calls);
    failing.start = async () => {
      throw original;
    };
    failing.stop = async () => {
      throw cleanup;
    };
    const composite = new CompositeApplicationModule([
      applicationModule("test", [resource("database", calls), failing]),
    ]);
    const error = await composite.start().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).cause).toBe(original);
    expect((error as AggregateError).errors[1].errors).toContain(cleanup);
    expect(calls).toContain("stop:database");
    await composite.stop();
  });

  it("starts resources in order and stops them in reverse order", async () => {
    const calls: string[] = [];
    const database = resource("database", calls);
    const redis = resource("redis", calls);
    const queue = resource("queue", calls);
    const scheduler = resource("scheduler", calls);
    const composite = new CompositeApplicationModule([
      applicationModule("chat", [database, redis, queue, scheduler]),
    ]);

    await composite.start();
    await composite.stop();

    expect(calls).toEqual([
      "start:database",
      "start:redis",
      "start:queue",
      "start:scheduler",
      "stop:scheduler",
      "stop:queue",
      "stop:redis",
      "stop:database",
    ]);
  });
});
