import { describe, expect, it } from "vitest";
import { Container } from "@stele/DI/container";

describe("Container", () => {
  it("resolves singleton providers once by default", async () => {
    const container = new Container();
    let calls = 0;

    container.register("value", () => {
      calls += 1;
      return { ok: true };
    });

    const first = await container.resolve<{ ok: boolean }>("value");
    const second = await container.resolve<{ ok: boolean }>("value");

    expect(first).toBe(second);
    expect(calls).toBe(1);
  });

  it("resolves non-singleton providers each time", async () => {
    const container = new Container();
    let calls = 0;

    container.register(
      "value",
      () => {
        calls += 1;
        return { call: calls };
      },
      { singleton: false },
    );

    const first = await container.resolve<{ call: number }>("value");
    const second = await container.resolve<{ call: number }>("value");

    expect(first).not.toBe(second);
    expect(first.call).toBe(1);
    expect(second.call).toBe(2);
  });

  it("checks if a provider is registered with has", () => {
    const container = new Container();

    expect(container.has("missing")).toBe(false);

    container.register("exists", () => "hello");
    expect(container.has("exists")).toBe(true);
  });
});
