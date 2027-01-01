import { describe, expect, it } from "vitest";
import {
  ConfigService,
  HttpContext,
  Service,
  ServiceOverride,
  Token,
  factory,
} from "../index";
import { Injection } from "../application/injection";

describe("operation injection scopes", () => {
  it("isolates concurrent operation scopes", async () => {
    const stopped: Service[] = [];
    class Shared extends Service {
      override async stop() {
        stopped.push(this);
      }
    }
    class Replacement extends Shared {}
    class Local extends Service {
      override async stop() {
        stopped.push(this);
      }
    }
    const local = new Token<Local>("local");
    class Handler extends Service {
      static readonly inject = [Shared, local] as const;
      constructor(
        readonly shared: Shared,
        readonly local: Local,
      ) {
        super();
      }
      override async stop() {
        stopped.push(this);
      }
    }
    const graph = new Injection(
      new ConfigService(),
      [new ServiceOverride(Shared, Replacement)],
      [factory(local, () => new Local()).request()],
    );
    const binding = graph.prepareOperation(Handler);
    const first = graph.operation();
    const second = graph.operation();
    const ready = Promise.withResolvers<Handler>();
    const release = Promise.withResolvers<void>();
    const pending = first.run(async () => {
      ready.resolve(await first.get(binding));
      await release.promise;
      return first.get(binding);
    });
    const a = await ready.promise;
    const b = await second.run(() => second.get(binding));
    expect(a.shared).toBeInstanceOf(Replacement);
    expect(a.shared).toBe(b.shared);
    expect(a.local).not.toBe(b.local);
    expect(stopped).toHaveLength(2);
    expect(stopped[0]).toBe(b);
    expect(stopped[1]).toBe(b.local);
    release.resolve();
    expect(await pending).toBe(a);
    expect(stopped).toHaveLength(4);
    expect(stopped[2]).toBe(a);
    expect(stopped[3]).toBe(a.local);
  });

  it("rejects transitive HttpContext", () => {
    const path = new Token<string>("path");
    class Handler extends Service {
      static readonly inject = [path] as const;
    }
    const graph = new Injection(new ConfigService(), [], [
      factory(path, (ctx) => ctx.pathname, [HttpContext]).transient(),
    ]);
    expect(() => graph.prepareOperation(Handler)).toThrow(/HttpContext/);
  });

  it("rolls back a failing scoped start", async () => {
    const events: string[] = [];
    const failure = new Error("failed start");
    class Local extends Service {
      override async start() {
        events.push("start local");
      }
      override async stop() {
        events.push("stop local");
      }
    }
    const local = new Token<Local>("local");
    class Handler extends Service {
      static readonly inject = [local] as const;
      override async start() {
        throw failure;
      }
      override async stop() {
        events.push("stop handler");
      }
    }
    const graph = new Injection(new ConfigService(), [], [
      factory(local, () => new Local()).request(),
    ]);
    const binding = graph.prepareOperation(Handler);
    const scope = graph.operation();
    await expect(scope.run(() => scope.get(binding))).rejects.toBe(failure);
    expect(events).toEqual(["start local", "stop handler", "stop local"]);
  });

  it("preserves both work and cleanup failures", async () => {
    const work = new Error("work");
    const cleanup = new Error("cleanup");
    const local = new Token<object>("local");
    class Handler extends Service {
      static readonly inject = [local] as const;
      override async stop() {
        throw cleanup;
      }
    }
    const graph = new Injection(new ConfigService(), [], [
      factory(local, () => ({})).request(),
    ]);
    const binding = graph.prepareOperation(Handler);
    const scope = graph.operation();
    await expect(
      scope.run(async () => {
        await scope.get(binding);
        throw work;
      }),
    ).rejects.toMatchObject({ errors: [work, { errors: [cleanup] }] });
  });
});
