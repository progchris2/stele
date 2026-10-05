import { describe, expect, it } from "bun:test";
import { Container } from "../DI/container";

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

  it("coalesces simultaneous singleton resolutions", async () => {
    const container = new Container();
    let calls = 0;
    let release!: (value: { call: number }) => void;
    const pending = new Promise<{ call: number }>((resolve) => {
      release = resolve;
    });
    container.register("value", () => {
      calls += 1;
      return pending;
    });

    const resolutions = Array.from({ length: 20 }, () =>
      container.resolve<{ call: number }>("value"),
    );
    await Promise.resolve();

    expect(calls).toBe(1);
    release({ call: calls });
    const values = await Promise.all(resolutions);
    expect(values.every((value) => value === values[0])).toBe(true);
  });

  it("retries a singleton factory after rejection", async () => {
    const container = new Container();
    let calls = 0;
    const failure = new Error("temporary failure");
    container.register("value", () => {
      calls += 1;
      if (calls === 1) throw failure;
      return "ready";
    });

    await expect(container.resolve("value")).rejects.toBe(failure);
    await expect(container.resolve("value")).resolves.toBe("ready");
    expect(calls).toBe(2);
  });

  it("invalidates a cached singleton when its provider is replaced", async () => {
    const container = new Container();
    container.register("value", () => "first");
    expect(await container.resolve<string>("value")).toBe("first");

    container.register("value", () => "second");

    expect(await container.resolve<string>("value")).toBe("second");
  });

  it("does not cache a stale in-flight value after provider replacement", async () => {
    const container = new Container();
    let release!: (value: string) => void;
    container.register(
      "value",
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const oldResolution = container.resolve<string>("value");
    await Promise.resolve();

    container.register("value", () => "new");
    expect(await container.resolve<string>("value")).toBe("new");

    release("old");
    expect(await oldResolution).toBe("old");
    expect(await container.resolve<string>("value")).toBe("new");
  });
});
