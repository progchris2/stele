import { describe, expect, it, vi } from "vitest";

const mock = vi.fn;
import { Readiness } from "../services/readiness";

describe("health probes", () => {
  it("keeps liveness independent and hides dependency failures", async () => {
    let available = false;
    const health = new Readiness(
      [
        async () => {
          if (!available) throw new Error("password=secret internal address");
        },
      ],
      20,
      0,
    );
    expect(health.live().status).toBe(200);
    const failed = await health.ready();
    expect(failed.status).toBe(503);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
    expect(await failed.text()).toBe('{"status":"unavailable"}');
    available = true;
    expect((await health.ready()).status).toBe(200);
  });

  it("bounds latency and never multiplies hung operations after timeout", async () => {
    let finish!: () => void;
    const probe = mock(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const health = new Readiness([probe], 25, 0);
    const start = Date.now();
    expect(
      (
        await Promise.all(Array.from({ length: 100 }, () => health.ready()))
      ).every((r) => r.status === 503),
    ).toBe(true);
    expect(Date.now() - start).toBeLessThan(250);
    await health.ready();
    expect(probe).toHaveBeenCalledTimes(1);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("caches brief results and checks dependencies in parallel", async () => {
    const probes = Array.from({ length: 3 }, () => mock(async () => {}));
    const health = new Readiness(probes);
    await health.ready();
    await health.ready();
    for (const probe of probes) expect(probe).toHaveBeenCalledTimes(1);
  });
});
