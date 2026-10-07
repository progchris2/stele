import { describe, expect, it } from "vitest";
import { createApplicationContainer } from "../application-container";
import { Container } from "../container";
import type { Handler } from "../../router/definitions";
import { HealthModule } from "../../modules/health-module";

describe("Feature: createApplicationContainer", () => {
  const request = new Request("http://localhost/ready");
  const context = { method: "GET", pathname: "/ready", params: {}, query: new URLSearchParams() };

  it("keeps dependency-only health handlers and default registrations unchanged", async () => {
    const original = await new HealthModule().getRouteHandlers();
    const container = createApplicationContainer([], original);
    const handlers = await container.resolve<Record<string, Handler>>("routeHandlers");
    expect(handlers).toBe(original);
    expect((await handlers["health.ready"]!(request, context)).status).toBe(200);
    expect(await createApplicationContainer([]).resolve("routeHandlers")).toEqual({});
  });

  it("optionally checks admission before and after injected dependency readiness", async () => {
    let admitted = false;
    let calls = 0;
    let release!: () => void;
    const original = await new HealthModule({ probeCacheMs: 0, readinessProbes: [() => {
      calls++;
      return new Promise<void>((resolve) => { release = resolve; });
    }] }).getRouteHandlers();
    const container = createApplicationContainer([], original, { isReady: () => admitted });
    const handlers = await container.resolve<Record<string, Handler>>("routeHandlers");
    expect((await handlers["health.ready"]!(request, context)).status).toBe(503);
    expect(calls).toBe(0);
    admitted = true;
    const pending = handlers["health.ready"]!(request, context);
    await Promise.resolve();
    expect(calls).toBe(1);
    admitted = false;
    release();
    expect((await pending).status).toBe(503);
    expect(handlers["health.live"]).toBe(original["health.live"]);
  });
  it("createApplicationContainer is defined", () => {
    expect(createApplicationContainer).toBeDefined();
  });

  it("createApplicationContainer return the intance of Container", () => {
    const container = createApplicationContainer();
    expect(container).toBeInstanceOf(Container);
  })
});