import { createServer } from "node:http2";
import { expect, it, vi } from "vitest";
import type { OperationContext } from "stele-core";
import { grpc } from "stele-grpc";
import { certificates } from "../../stele-tcp/tests/certificates";
import { reserve } from "../examples/inventory";
import {
  channel,
  defaults,
  fixture,
  frame,
  grant,
  hostname,
  request,
  rpc,
  send,
  success,
} from "./fixture";

function bind(port: number) {
  expect(port).toBeGreaterThan(0);
  return Bun.listen({ hostname, port, exclusive: true, socket: { data() {} } });
}

it("validates limits, bindings and TLS before opening a listener", () => {
  for (const key of [
    "maxInFlight",
    "maxMessageBytes",
    "maxMetadataBytes",
    "timeoutMs",
  ])
    for (const value of [
      -1,
      0,
      0.1,
      Infinity,
      NaN,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      expect(() => grpc({ ...defaults, [key]: value })).toThrow(RangeError);
  expect(() => grpc({ ...defaults, timeoutMs: 2 ** 31 })).toThrow();
  expect(() => grpc({ ...defaults, maxMessageBytes: 2 ** 32 })).toThrow();
  for (const hostname of [
    "localhost",
    "0.0.0.0",
    "127.0.0.1.example.org",
    "::",
    "",
  ])
    expect(() => grpc({ ...defaults, hostname })).toThrow();
  for (const hostname of ["127.0.0.1", "127.0.0.2", "::1"])
    expect(grpc({ ...defaults, hostname }).endpoint).toEqual({
      kind: "listener",
      port: 0,
    });
  for (const tls of [{}, { cert: "x", key: "x", rejectUnauthorized: false }])
    expect(() => grpc({ ...defaults, tls })).toThrow();
  const { route } = fixture();
  expect(() => grpc({ ...defaults, routes: [route, route] })).toThrow();
});

it("serves real TLS with a trusted certificate", async () => {
  const { key, cert, ca } = certificates();
  const server = fixture({ tls: { key, cert } });
  await send(await server.open(ca), 0);
  expect(server.calls).toHaveLength(1);
});

it("reserves no port in memory and releases each network execution", async () => {
  const { app, ports } = fixture();
  await app.inspect();
  await app.start();
  expect(ports).toEqual([]);
  await app.stop();
  for (let i = 0; i < 2; i++) {
    await app.listen();
    expect(ports).toHaveLength(i + 1);
    await Promise.all([app.stop(), app.stop()]);
    bind(ports[i]!).stop(true);
    expect(app.hasPendingWork()).toBe(false);
  }
});

it("rejects an occupied port and rolls back a failing bind callback", async () => {
  const busy = Bun.listen({ hostname, port: 0, socket: { data() {} } });
  try {
    await expect(fixture({ port: busy.port }).app.listen()).rejects.toThrow();
  } finally {
    busy.stop(true);
  }
  let port = 0;
  const server = fixture({
    onBound(value) {
      port = value;
      throw Error("failed");
    },
  });
  await expect(server.app.listen()).rejects.toThrow();
  bind(port).stop(true);
});

it("releases a late bind", async () => {
  const entered = Promise.withResolvers<number>();
  const finish = Promise.withResolvers<void>();
  const server = fixture({
    async onBound(port) {
      entered.resolve(port);
      await finish.promise;
    },
  });
  const start = server.app.listen();
  const port = await entered.promise;
  await send(channel(port), 14);
  const stop = server.app.stop();
  finish.resolve();
  await start;
  await stop;
  expect(server.app.hasPendingWork()).toBe(false);
  bind(port).stop(true);
});

it("bounds a fragmented request before authentication and decoding, even without END_STREAM", async () => {
  const checked: number[] = [];
  const method = {
    ...reserve,
    input: {
      ...reserve.input,
      validateBinary(bytes: Uint8Array) {
        checked.push(bytes.length);
        reserve.input.validateBinary!(bytes);
      },
    },
  };
  let attempts = 0;
  const server = fixture({
    method,
    maxInFlight: 1,
    maxMessageBytes: 5,
    async authenticate() {
      attempts++;
      return grant();
    },
  });
  const client = await server.open();
  const auth = { authorization: "secret" };
  const call = rpc(client, auth);
  const bytes = frame(request);
  await vi.waitFor(() => server.metric("queued_messages", 1));
  server.metric("queued_bytes", 0);
  server.metric("active_sessions", 1);
  await send(client, 8, auth);
  expect(attempts).toBe(1);
  call.stream.write(bytes.subarray(0, 2));
  await vi.waitFor(() => server.metric("queued_bytes", 2));
  expect(checked).toEqual([]);
  call.stream.write(bytes.subarray(2, 6));
  call.stream.end(bytes.subarray(6));
  expect(await call.result(0)).toEqual(frame(Buffer.from([8, 1, 18, 1, 65])));
  expect(attempts).toBe(1);
  const oversize = rpc(client, auth);
  oversize.stream.write(Buffer.from([0, 0, 0, 0, 6]));
  await oversize.result(8);
  oversize.stream.close();
  expect(checked).toEqual([5]);
  expect(server.calls).toHaveLength(1);
  server.metric("queued_bytes", 0);
  server.metric("queued_messages", 0);
  server.metric("rejected_total", 2);
  await server.app.stop();
  server.metric("active_sessions", 0);
});

it("enforces the outbound byte limit inclusively after Protobuf serialization", async () => {
  let receipt = success.reservationId as string;
  const server = fixture({ maxMessageBytes: 5 }, async () => ({
    confirmed: true,
    reservationId: receipt,
  }));
  const client = await server.open();
  expect((await send(client, 0)).length).toBe(10);
  receipt = "AB";
  await send(client, 8);
  expect(server.calls).toHaveLength(2);
  server.metric("rejected_total", 0);
});

it("refuses ambiguous, lossy and incomplete input without any business call", async () => {
  const server = fixture();
  const client = await server.open();
  for (const body of [
    Buffer.alloc(0),
    Buffer.from([0, 0, 0, 0]),
    frame(request).subarray(0, 9),
    Buffer.concat([frame(request), frame(request)]),
    frame(Buffer.from([10, 1, 65, 16, 0])),
    frame(Buffer.from([10, 1, 65, 16, 129, 128, 128, 128, 16])),
    frame(Buffer.from([10, 129, 128, 128, 128, 16, 65, 16, 1])),
    frame(Buffer.from([8, 1, 65, 16, 1])),
    frame(Buffer.from([10, 1, 65, 16, 1, 26, 4])),
  ])
    await send(client, 3, {}, body);
  expect(server.calls).toEqual([]);
  await send(client, 0, {}, frame(Buffer.from([10, 1, 65, 16, 1, 24, 1])));
  expect(server.inputs).toEqual([{ sku: "A", quantity: 1 }]);
});

it("rejects oversized metadata and invalid or expired timeout before verification", async () => {
  let attempts = 0;
  const server = fixture({
    maxMetadataBytes: 512,
    async authenticate() {
      attempts++;
      return grant();
    },
  });
  const client = await server.open();
  const auth = { authorization: "secret" };
  await send(client, 8, { authorization: "x".repeat(513) });
  await send(client, 4, { ...auth, "grpc-timeout": "0m" });
  await send(client, 3, { ...auth, "grpc-timeout": "100x" });
  expect(attempts).toBe(0);
  expect(server.calls).toEqual([]);
});

it("preserves admitted work and refuses later calls on the same connection", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const server = fixture({}, async (_, ctx) => {
    entered.resolve(ctx);
    await release.promise;
    return success;
  });
  const client = await server.open();
  const goaway = Promise.withResolvers<number>();
  client.once("goaway", (code) => goaway.resolve(code));
  const result = send(client, 0);
  const ctx = await entered.promise;
  const stop = server.app.stop();
  try {
    await vi.waitFor(() => expect(ctx.draining.aborted).toBe(true));
    expect(ctx.signal.aborted).toBe(false);
    bind(server.ports[0]!).stop(true);
    // Bun closes the listener with GOAWAY, without resetting admitted streams.
    expect(await goaway.promise).toBe(0);
    expect(() => rpc(client)).toThrow(/GOAWAY/);
  } finally {
    release.resolve();
    await stop;
  }
  await result;
  expect(server.calls).toHaveLength(1);
  expect(server.app.hasPendingWork()).toBe(false);
});

it("keeps Core cleanup tracked when a handler ignores shutdown cancellation", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const server = fixture({ shutdownTimeoutMs: 80 }, async (_, ctx) => {
    entered.resolve(ctx);
    await release.promise;
    return success;
  });
  const result = send(await server.open(), 1);
  const ctx = await entered.promise;
  try {
    await expect(server.app.stop()).rejects.toThrow();
    expect(ctx.signal.aborted).toBe(true);
    await result;
    expect(server.app.hasPendingWork()).toBe(true);
  } finally {
    release.resolve();
    await server.app.stop();
  }
  expect(server.app.hasPendingWork()).toBe(false);
});

it("cancels client loss without making the listener unavailable", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const server = fixture({}, async (_, ctx) => {
    if (server.calls.length === 1) {
      entered.resolve(ctx);
      await new Promise<void>((resolve) =>
        ctx.signal.addEventListener("abort", () => resolve()),
      );
    }
    return success;
  });
  const client = await server.open();
  const call = rpc(client);
  call.stream.end(frame(request));
  const ctx = await entered.promise;
  client.destroy();
  await vi.waitFor(() => expect(ctx.signal.aborted).toBe(true));
  await send(channel(server.ports[0]!), 0);
  expect(server.calls).toHaveLength(2);
});

it("reports unexpected listener loss to the host exactly once", async () => {
  const prototype = Object.getPrototypeOf(createServer());
  const listen = vi.spyOn(prototype, "listen");
  const fatal = vi.fn();
  const instance = grpc(defaults).create({
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    accepting: () => true,
    fatal,
    dispatch: async () => undefined,
  });
  try {
    await instance.open();
    const listener = listen.mock.instances[0] as ReturnType<
      typeof createServer
    >;
    listener.close();
    await vi.waitFor(() => expect(fatal).toHaveBeenCalledTimes(1));
  } finally {
    listen.mockRestore();
    await instance.close();
  }
  expect(instance.hasPendingWork()).toBe(false);
});

it("does not announce a port when withdrawal beats the listen callback", async () => {
  const withdrawal = new AbortController();
  const announced: number[] = [];
  const listener = grpc({
    ...defaults,
    onBound: (port) => announced.push(port),
  }).create({
    mode: "network",
    signal: withdrawal.signal,
    draining: new AbortController().signal,
    accepting: () => true,
    fatal: () => {
      throw Error("unexpected fatal");
    },
    dispatch: async () => undefined,
  });
  const opening = listener.open();
  withdrawal.abort();
  await opening;
  await listener.close();
  expect(announced).toEqual([]);
  expect(listener.hasPendingWork()).toBe(false);
});

it("expires an incomplete frame, resets its stream and leaves the channel usable", async () => {
  const server = fixture({ timeoutMs: 200, maxInFlight: 1 });
  const client = await server.open();
  const held = rpc(client);
  const closed = Promise.withResolvers<void>();
  held.stream.once("close", () => closed.resolve());
  held.stream.write(Buffer.from([0, 0, 0, 0, 5, 10]));
  await held.result(4);
  await closed.promise;
  expect(server.calls).toEqual([]);
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
  await send(client, 0);
});

it("rechecks acceptance after verification and rejects new calls on a live channel", async () => {
  const { route } = fixture();
  let active = true;
  let port = 0;
  let effects = 0;
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const listener = grpc({
    ...defaults,
    routes: [route],
    onBound: (p) => {
      port = p;
    },
    async authenticate() {
      entered.resolve();
      await finish.promise;
      return grant();
    },
  }).create({
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    accepting: () => active,
    fatal: () => {
      throw Error("unexpected fatal");
    },
    dispatch: async () => {
      effects++;
      return success;
    },
  });
  try {
    await listener.open();
    const client = channel(port);
    const auth = { authorization: "secret" };
    const pending = send(client, 14, auth);
    await entered.promise;
    active = false;
    finish.resolve();
    await pending;
    await send(client, 14, auth);
    expect(effects).toBe(0);
  } finally {
    finish.resolve();
    await listener.close();
  }
  expect(listener.hasPendingWork()).toBe(false);
});

it("tracks a backpressured response and clears it on a stream reset", async () => {
  const started = Promise.withResolvers<void>();
  const server = fixture({ maxMessageBytes: 524_288 }, async () => {
    started.resolve();
    return { confirmed: true, reservationId: "A".repeat(262_144) };
  });
  const client = await server.open();
  const blocked = rpc(client);
  blocked.stream.pause();
  blocked.stream.end(frame(request));
  await started.promise;
  await vi.waitFor(() => server.metric("queued_messages", 1));
  // 5-byte envelope, bool tag/value, string tag and three-byte length.
  server.metric("queued_bytes", 262_155);
  blocked.stream.close(8);
  await vi.waitFor(() => server.metric("queued_messages", 0));
  server.metric("queued_bytes", 0);
  await server.app.stop();
  expect(server.app.hasPendingWork()).toBe(false);
});

it.each(["deadline", "shutdown"])(
  "cancels a stalled write on %s without help from the peer",
  async (mode) => {
    const entered = Promise.withResolvers<void>();
    let attempts = 0;
    const server = fixture(
      {
        maxMessageBytes: 524_288,
        maxInFlight: 1,
        timeoutMs: mode === "deadline" ? 180 : 10_000,
        shutdownTimeoutMs: 600,
      },
      async () => {
        if (++attempts > 1) return success;
        entered.resolve();
        return { confirmed: true, reservationId: "A".repeat(262_144) };
      },
    );
    const client = await server.open();
    const blocked = rpc(client);
    blocked.stream.pause();
    blocked.stream.end(frame(request));
    await entered.promise;
    await vi.waitFor(() => server.metric("queued_bytes", 262_155));
    if (mode === "deadline") {
      await vi.waitFor(() => server.metric("slow_closures_total", 1));
      await vi.waitFor(() => server.metric("queued_messages", 0));
      server.metric("queued_bytes", 0);
      await vi.waitFor(() => expect(blocked.stream.rstCode).toBe(8));
      await send(client, 0);
      expect(attempts).toBe(2);
    }
    await server.app.stop();
    server.metric("queued_messages", 0);
    server.metric("queued_bytes", 0);
    server.metric("active_sessions", 0);
    expect(server.app.hasPendingWork()).toBe(false);
  },
);

it("keeps a second admitted RPC alive when its neighbor's write expires", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const server = fixture(
    { maxMessageBytes: 524_288, maxInFlight: 2 },
    async (input, ctx) => {
      if (input.sku === "A")
        return { confirmed: true, reservationId: "A".repeat(262_144) };
      entered.resolve(ctx);
      await release.promise;
      return success;
    },
  );
  const client = await server.open();
  const blocked = rpc(client, { "grpc-timeout": "200m" });
  blocked.stream.pause();
  blocked.stream.end(frame(request));
  const healthy = send(client, 0, {}, frame(Buffer.from([10, 1, 66, 16, 1])));
  try {
    const ctx = await entered.promise;
    await vi.waitFor(() => expect(blocked.stream.rstCode).toBe(8));
    expect(ctx.signal.aborted).toBe(false);
    server.metric("queued_bytes", 0);
  } finally {
    release.resolve();
  }
  await healthy;
  expect(server.calls).toHaveLength(2);
});

it("cancels a stalled write that starts after withdrawal", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const server = fixture(
    {
      maxMessageBytes: 524_288,
      timeoutMs: 10_000,
      shutdownTimeoutMs: 600,
    },
    async (_, ctx) => {
      entered.resolve(ctx);
      await release.promise;
      return { confirmed: true, reservationId: "A".repeat(262_144) };
    },
  );
  const client = await server.open();
  const blocked = rpc(client);
  blocked.stream.pause();
  blocked.stream.end(frame(request));
  const ctx = await entered.promise;
  const stop = server.app.stop();
  try {
    await vi.waitFor(() => expect(ctx.draining.aborted).toBe(true));
    expect(ctx.signal.aborted).toBe(false);
  } finally {
    release.resolve();
  }
  await stop;
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
  server.metric("slow_closures_total", 1);
  expect(server.app.hasPendingWork()).toBe(false);
});

it("keeps a healthy full-size reply across withdrawal", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const server = fixture({}, async (_, ctx) => {
    entered.resolve(ctx);
    await release.promise;
    return { confirmed: true, reservationId: "A".repeat(65_530) };
  });
  const reply = send(await server.open(), 0);
  const ctx = await entered.promise;
  const stop = server.app.stop();
  try {
    await vi.waitFor(() => expect(ctx.draining.aborted).toBe(true));
  } finally {
    release.resolve();
  }
  expect((await reply).byteLength).toBe(65_541);
  await stop;
  server.metric("slow_closures_total", 0);
  expect(server.app.hasPendingWork()).toBe(false);
});

it("closes a TCP peer that never starts the TLS handshake", async () => {
  const { key, cert, ca } = certificates();
  let port = 0;
  const instance = grpc({
    ...defaults,
    tls: { key, cert },
    onBound: (bound) => {
      port = bound;
    },
  }).create({
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    accepting: () => true,
    fatal: () => {
      throw Error("unexpected fatal");
    },
    dispatch: async () => undefined,
  });
  await instance.open();
  const peer = await Bun.connect({
    hostname,
    port,
    socket: { data() {}, error() {} },
  });
  try {
    // Ensure the listener has accepted the first socket before stopping it.
    await send(channel(port, ca), 12);
    await instance.close();
    expect(instance.hasPendingWork()).toBe(false);
  } finally {
    peer.terminate();
  }
});

it("immediately retires TLS clients without HTTP/2 negotiation", async () => {
  const { key, cert, ca } = certificates();
  const server = fixture({ tls: { key, cert } });
  await server.app.listen();
  const closed = Promise.withResolvers<void>();
  const peer = await Bun.connect({
    hostname,
    port: server.ports[0]!,
    tls: { ca, serverName: "localhost", rejectUnauthorized: true },
    socket: {
      data() {},
      error() {},
      close() {
        closed.resolve();
      },
    },
  });
  try {
    await closed.promise;
    expect(server.calls).toEqual([]);
  } finally {
    peer.terminate();
  }
});
