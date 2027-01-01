import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  type OperationContext,
} from "stele-core";
import { udp, type UdpOptions } from "stele-udp";
import { expect, it, onTestFinished, vi } from "vitest";

const hostname = "127.0.0.1";
const defaults: UdpOptions = {
  name: "test",
  port: 0,
  operations: [],
  authenticate: "public",
};

function application(options: UdpOptions) {
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    transports: [udp(options)],
  });
  onTestFinished(() => app.stop());
  return app;
}

it("does not infer identity from the sender", async () => {
  const tenants: string[] = [];
  const verified: string[] = [];
  const decisions: string[] = [];
  class Access extends OperationPolicy<string> {
    async allows(input: string, ctx: OperationContext) {
      decisions.push(input);
      return input === ctx.principal?.tenant;
    }
  }
  class Record extends OperationHandler<string, void> {
    async handle(_input: string, ctx: OperationContext) {
      tenants.push(ctx.principal!.tenant);
    }
  }
  let port = 0;
  const app = application({
    ...defaults,
    operations: [
      operation({
        name: "metric",
        parse: String,
        handler: Record,
        access: Access,
      }),
    ],
    onBound: (bound) => (port = bound),
    async authenticate(proof) {
      verified.push(proof);
      if (proof === "a") return { tenant: "north", subject: "alice" };
      if (proof === "b") return { tenant: "south", subject: "bob" };
      throw new Error("invalid proof");
    },
  });
  await app.listen();
  let replies = 0;
  const sender = await Bun.udpSocket({
    hostname,
    port: 0,
    socket: {
      data() {
        replies++;
      },
    },
  });
  onTestFinished(() => sender.close());
  function send(input: string, extra: object = {}) {
    const body = {
      v: 1,
      type: "datagram",
      operation: "metric",
      input,
      ...extra,
    };
    expect(sender.send(JSON.stringify(body), port, hostname)).toBe(true);
  }
  const metric = (name: string, value: number) =>
    expect(app.metrics).toContain(
      `stele_transport_${name}{transport="test"} ${value}\n`,
    );
  const outcome = (name: string, count: number) =>
    expect(app.metrics).toContain(
      `stele_operation_duration_seconds_count{transport="test",outcome="${name}"} ${count}\n`,
    );

  send("north", { proof: "a" });
  await vi.waitFor(() => outcome("success", 1));
  send("north", { proof: "invalid" });
  await vi.waitFor(() => metric("rejected_total", 1));
  send("north");
  await vi.waitFor(() => metric("rejected_total", 2));
  send("south", { proof: "a", principal: { tenant: "south", subject: "bob" } });
  await vi.waitFor(() => metric("rejected_total", 3));
  send("south", { proof: "a" });
  await vi.waitFor(() => outcome("denied", 1));
  send("south", { proof: "b" });
  await vi.waitFor(() => outcome("success", 2));
  expect(tenants).toEqual(["north", "south"]);
  expect(verified).toEqual(["a", "invalid", "a", "b"]);
  expect(decisions).toEqual(["north", "south", "south"]);
  metric("rejected_total", 3);
  metric("errors_total", 0);
  metric("active_sessions", 0);
  await app.stop();
  expect(replies).toBe(0);
});

it("allows verification while Core still counts an expired handler", async () => {
  const expired = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const verified: string[] = [];
  const handled: string[] = [];
  class Record extends OperationHandler<string, void> {
    async handle(input: string, ctx: OperationContext) {
      handled.push(input);
      ctx.signal.addEventListener("abort", () => expired.resolve(), {
        once: true,
      });
      await release.promise;
    }
  }
  let port = 0;
  const app = application({
    ...defaults,
    maxInFlight: 1,
    timeoutMs: 100,
    onBound: (bound) => (port = bound),
    async authenticate(proof) {
      verified.push(proof);
      return { tenant: "north", subject: "alice" };
    },
    operations: [
      operation({
        name: "metric",
        parse: String,
        handler: Record,
        access: "public",
      }),
    ],
  });
  await app.listen();
  const sender = await Bun.udpSocket({ hostname, port: 0 });
  onTestFinished(() => sender.close());
  function send(input: string) {
    const body = {
      v: 1,
      type: "datagram",
      operation: "metric",
      input,
      proof: input,
    };
    expect(sender.send(JSON.stringify(body), port, hostname)).toBe(true);
  }
  try {
    send("first");
    await expired.promise;
    send("second");
    await vi.waitFor(() =>
      expect(app.metrics).toContain(
        'stele_operation_duration_seconds_count{transport="test",outcome="overloaded"} 1\n',
      ),
    );
    expect(verified).toEqual(["first", "second"]);
    expect(handled).toEqual(["first"]);
    expect(app.metrics).toContain(
      'stele_operation_active{transport="test"} 1\n',
    );
  } finally {
    release.resolve();
  }
  await app.stop();
  expect(app.hasPendingWork()).toBe(false);
});

it("validates the loopback address, limits and bindings before opening", () => {
  expect(udp(defaults)).toMatchObject({
    endpoint: { kind: "listener", port: 0 },
    maxInFlight: 64,
  });
  for (const key of ["maxDatagramBytes", "maxInFlight", "timeoutMs"])
    for (const value of [-1, 0, 0.1, NaN, Infinity])
      expect(() => udp({ ...defaults, [key]: value })).toThrow(RangeError);
  for (const invalid of [
    { timeoutMs: 2 ** 31 },
    { maxDatagramBytes: 65_508 },
    { port: -1 },
    { port: 65_536 },
    { onBound: 0 },
    { authenticate: false },
    { operations: [{ name: "é".repeat(65) }] },
    { operations: [{ name: "\ud800" }] },
    ...["localhost", "127.1", "127.0.0.1.example", "0.0.0.0", "::", null].map(
      (hostname) => ({ hostname }),
    ),
  ])
    expect(() => udp({ ...defaults, ...invalid } as UdpOptions)).toThrow();
  for (const hostname of ["127.0.0.1", "127.0.0.7", "::1"])
    expect(() => udp({ ...defaults, hostname })).not.toThrow();
});

it("binds only in network mode and releases the socket after withdrawal", async () => {
  const ports: number[] = [];
  const options = { ...defaults, onBound: (port: number) => ports.push(port) };
  const app = application(options);
  options.onBound = () => {
    throw new Error("mutated options");
  };
  await app.inspect();
  await app.start();
  expect(ports).toEqual([]);
  await app.stop();
  await app.listen();
  expect(ports).toHaveLength(1);
  expect(ports[0]).toBeGreaterThan(0);
  await app.stop();
  expect(app.hasPendingWork()).toBe(false);
  (await Bun.udpSocket({ hostname, port: ports[0]! })).close();
});

it("rolls back the socket if the binding callback fails", async () => {
  let port = 0;
  const app = application({
    ...defaults,
    onBound(bound) {
      port = bound;
      throw new Error("binding failed");
    },
  });
  await expect(app.listen()).rejects.toThrow("binding failed");
  expect(port).toBeGreaterThan(0);
  (await Bun.udpSocket({ hostname, port })).close();
});
