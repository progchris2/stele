import { expect, it, onTestFinished, vi } from "vitest";
import { lengthPrefixed, type TcpFraming } from "stele-tcp";
import {
  connectTcp,
  TcpError,
  type TcpClientOptions,
  type TcpMethod,
} from "stele-tcp/client";
import {
  createProtocol,
  type CallFrame,
  type RequestFrame,
  type ResponseFrame,
} from "../src/protocol";
import { certificates } from "./certificates";

const hostname = "127.0.0.1";
const ready = { v: 1, type: "ready" } as const;
function parseText(raw: unknown) {
  if (typeof raw !== "string") throw new Error("sensitive parse failure");
  return raw;
}
const echo: TcpMethod<string, string> = {
  name: "echo",
  parseInput: parseText,
  parseOutput: parseText,
};
function result(id: string, value: unknown): ResponseFrame {
  return { v: 1, type: "result", id, ok: true, value };
}

function peer(tls?: Bun.TLSOptions, onCall?: (frame: CallFrame) => void) {
  const protocol = createProtocol();
  const closed = Promise.withResolvers<void>();
  const frames: RequestFrame[] = [];
  let received = Promise.withResolvers<void>();
  let bytes = 0;
  let opens = 0;
  let socket: Bun.Socket;
  const listener = Bun.listen({
    hostname,
    port: 0,
    ...(tls && { tls }),
    socket: {
      open(connection) {
        socket = connection;
        opens++;
      },
      handshake() {},
      data(_connection, chunk) {
        bytes += chunk.byteLength;
        decoder.push(chunk, (frame) => {
          if (frame.type === "call") onCall?.(frame);
          frames.push(frame);
          received.resolve();
        });
      },
      error(connection) {
        connection.terminate();
      },
      close() {
        closed.resolve();
      },
    },
  });
  const decoder = protocol.request.decoder();
  onTestFinished(() => listener.stop(true));
  async function read() {
    while (!frames.length) {
      await received.promise;
      received = Promise.withResolvers<void>();
    }
    return frames.shift()!;
  }
  function send(...frames: ResponseFrame[]) {
    socket.write(
      Buffer.concat(frames.map((frame) => protocol.response.encode(frame))),
    );
  }
  return {
    port: listener.port,
    get bytes() {
      return bytes;
    },
    get opens() {
      return opens;
    },
    get socket() {
      return socket;
    },
    closed: closed.promise,
    read,
    send,
    async call(): Promise<CallFrame> {
      const frame = await read();
      if (frame.type !== "call") throw new Error("Expected call");
      return frame;
    },
    async connect(options: Omit<TcpClientOptions, "port"> = {}) {
      const connecting = connectTcp({ port: listener.port, ...options });
      expect(await read()).toEqual({
        v: 1,
        type: "hello",
        ...(options.credential && { credential: options.credential }),
      });
      send(ready);
      const client = await connecting;
      onTestFinished(() => client.close());
      return client;
    },
  };
}

it("matches reversed replies", async () => {
  const server = peer();
  const client = await server.connect({ credential: "ticket" });
  const first = client.call(echo, "A", { commandId: "order-A" });
  const second = client.call(echo, "B");
  const a = await server.call();
  const b = await server.call();
  expect(a).toMatchObject({
    operation: "echo",
    input: "A",
    commandId: "order-A",
  });
  expect(a.deadlineMs).toBeGreaterThan(Date.now());
  expect(b.input).toBe("B");
  expect(a.id).not.toBe(b.id);
  server.send(result(b.id, b.input), result(a.id, a.input));
  const results = await Promise.all([first, second]);
  expect(results).toEqual(["A", "B"]);
  expect(server.opens).toBe(1);
});

it("never replays after disconnect", async () => {
  let writes = 0;
  const server = peer(undefined, () => {
    writes++;
  });
  const client = await server.connect();
  const effect = client.call(echo, "reserve", { commandId: "stable" });
  const call = await server.call();
  expect(call.input).toBe("reserve");
  server.socket.terminate();
  await expect(effect).rejects.toMatchObject({
    code: "disconnected",
    indeterminate: true,
  });
  await expect(client.call(echo, "new")).rejects.toMatchObject({
    code: "disconnected",
    indeterminate: false,
  });
  expect(writes).toBe(1);
  expect(server.opens).toBe(1);
});

it("rejects before writing on invalid input, timeout or early cancellation", async () => {
  const server = peer();
  const client = await server.connect();
  const controller = new AbortController();
  const { signal } = controller;
  await expect(
    client.call(echo, "discard", { signal: {} as AbortSignal }),
  ).rejects.toMatchObject({ code: "invalid", indeterminate: false });
  const aborting = {
    ...echo,
    parseInput: () => {
      controller.abort();
      return "discard";
    },
  };
  await expect(
    client.call(aborting, "discard", { signal }),
  ).rejects.toMatchObject({ code: "cancelled", indeterminate: false });
  await expect(client.call(echo, "discard", { signal })).rejects.toMatchObject({
    code: "cancelled",
    indeterminate: false,
  });
  await expect(
    client.call(echo, "discard", { timeoutMs: 0 }),
  ).rejects.toMatchObject({ code: "invalid", indeterminate: false });
  await expect(
    client.call(echo, "discard", { commandId: "" }),
  ).rejects.toMatchObject({ code: "invalid", indeterminate: false });
  await expect(client.call(echo, 42 as never)).rejects.toMatchObject({
    code: "invalid",
    indeterminate: false,
  });
  const valid = client.call(echo, "keep");
  const frame = await server.call();
  expect(frame.input).toBe("keep");
  server.send(result(frame.id, "kept"));
  await expect(valid).resolves.toBe("kept");
});

it.each(["cancelled", "timeout"] as const)(
  "isolates %s after emission and ignores late replies",
  async (code) => {
    const server = peer();
    const client = await server.connect({ maxPending: 2 });
    const controller = new AbortController();
    const abandoned = client.call(
      echo,
      "cancel",
      code === "timeout" ? { timeoutMs: 50 } : { signal: controller.signal },
    );
    const rejection = expect(abandoned).rejects.toMatchObject({
      code,
      indeterminate: true,
    });
    const other = client.call(echo, "keep");
    const a = await server.call();
    const b = await server.call();
    controller.abort();
    await rejection;
    expect(await server.read()).toEqual({ v: 1, type: "cancel", id: a.id });
    const fresh = client.call(echo, "new");
    const c = await server.call();
    expect(c.id).not.toBe(a.id);
    server.send(
      result(a.id, "late"),
      result(c.id, "fresh"),
      result(b.id, "kept"),
    );
    await expect(Promise.all([other, fresh])).resolves.toEqual([
      "kept",
      "fresh",
    ]);
  },
);

it("rejects only the affected call for invalid output or remote failure", async () => {
  const server = peer();
  const client = await server.connect();
  const bad = client.call(echo, "bad");
  const denied = client.call(echo, "denied");
  const good = client.call(echo, "good");
  const a = await server.call();
  const b = await server.call();
  const c = await server.call();
  const settled = Promise.allSettled([bad, denied, good]);
  server.send(
    result(a.id, 123),
    { v: 1, type: "result", id: b.id, ok: false, code: "denied" },
    result(c.id, "yes"),
  );
  expect(await settled).toMatchObject([
    { status: "rejected", reason: { code: "invalid", indeterminate: true } },
    { status: "rejected", reason: { code: "denied", indeterminate: false } },
    { status: "fulfilled", value: "yes" },
  ]);
  const error = await bad.catch((cause) => cause);
  expect(error).toBeInstanceOf(TcpError);
  expect(String(error)).not.toContain("sensitive");
});

it.each([
  { kind: "resolved promise", make: () => Promise.resolve("unexpected") },
  {
    kind: "rejected promise",
    make: () => Promise.reject(new Error("private parser failure")),
  },
  { kind: "pending promise", make: () => new Promise<never>(() => {}) },
  {
    kind: "rejecting thenable",
    make: () => ({
      then(_resolve: unknown, reject: (error: Error) => void) {
        reject(new Error("private parser failure"));
      },
    }),
  },
  { kind: "pending thenable", make: () => ({ then() {} }) },
])("rejects a $kind from either synchronous parser", async ({ make }) => {
  const server = peer();
  const client = await server.connect({ maxPending: 2 });
  // Simulate an untyped method or a validator with an inaccurate declaration.
  const parse: () => string = () => make() as never;
  const invalidInput = client.call({ ...echo, parseInput: parse }, "discard");
  await expect(invalidInput).rejects.toMatchObject({
    code: "invalid",
    indeterminate: false,
  });
  const output = client
    .call({ ...echo, parseOutput: parse }, "sent")
    .catch((error) => error);
  const healthy = client.call(echo, "healthy");
  const a = await server.call();
  const b = await server.call();
  expect([a.input, b.input]).toEqual(["sent", "healthy"]);
  server.send(result(a.id, "value"), result(b.id, "done"));
  await expect(healthy).resolves.toBe("done");
  // The earlier response must have settled even if its parser never resolves.
  const error = await Promise.race([output, Promise.resolve("still pending")]);
  expect(error).toBeInstanceOf(TcpError);
  expect(error).toMatchObject({ code: "invalid", indeterminate: true });
  expect(error.cause).toBeUndefined();
  expect(String(error)).not.toContain("private");
});

it("bounds pending work to 64 by default and releases every call on repeated close", async () => {
  const server = peer();
  const client = await server.connect();
  const pending = Promise.allSettled(
    Array.from({ length: 64 }, () => client.call(echo, "pending")),
  );
  await expect(client.call(echo, "excess")).rejects.toMatchObject({
    code: "overloaded",
    indeterminate: false,
  });
  const a = await server.call();
  await Promise.all([client.close(), client.close()]);
  await server.closed;
  expect(a.input).toBe("pending");
  const results = await pending;
  expect(results).toHaveLength(64);
  for (const result of results)
    expect(result).toMatchObject({
      status: "rejected",
      reason: { code: "disconnected", indeterminate: true },
    });
});

it("times out without ready and closes the socket", async () => {
  const server = peer();
  const connecting = connectTcp({ port: server.port, connectTimeoutMs: 50 });
  const rejection = expect(connecting).rejects.toMatchObject({
    code: "timeout",
    indeterminate: false,
  });
  expect(await server.read()).toEqual({ v: 1, type: "hello" });
  await rejection;
  await server.closed;
});

it("refuses a result before ready", async () => {
  const server = peer();
  const connecting = connectTcp({ port: server.port });
  await server.read();
  server.send(result("early", "no"));
  await expect(connecting).rejects.toMatchObject({
    code: "protocol",
    indeterminate: false,
  });
  await server.closed;
});

it.each(["partial", "duplicate ready", "oversize"])(
  "closes on a response fault (%s)",
  async (fault) => {
    const server = peer();
    const client = await server.connect({
      frameTimeoutMs: 50,
      maxFrameBytes: 512,
    });
    const pending = client.call(echo, "pending");
    await server.call();
    if (fault === "duplicate ready") server.send(ready);
    else
      server.socket.write(
        fault === "partial"
          ? new Uint8Array([0])
          : new Uint8Array([0, 0, 2, 1]),
      );
    await expect(pending).rejects.toMatchObject({
      code: "protocol",
      indeterminate: true,
    });
    await server.closed;
  },
);

it("uses the supplied framing in both directions", async () => {
  const encoded: number[] = [];
  const decoded: number[] = [];
  const framing: TcpFraming = {
    encode(body) {
      encoded.push(body.length);
      return lengthPrefixed.encode(body);
    },
    decoder(limit) {
      const inner = lengthPrefixed.decoder(limit);
      return {
        get pending() {
          return inner.pending;
        },
        push(chunk, emit) {
          inner.push(chunk, (body) => {
            decoded.push(body.length);
            emit(body);
          });
        },
        finish() {
          inner.finish();
        },
      };
    },
  };
  const server = peer();
  const client = await server.connect({ framing });
  const answer = client.call(echo, "text");
  const call = await server.call();
  server.send(result(call.id, "ok"));
  await expect(answer).resolves.toBe("ok");
  expect(encoded).toHaveLength(2);
  expect(decoded).toHaveLength(2);
});

it("rejects invalid limits and insecure options before dialing", async () => {
  const server = peer();
  for (const options of [
    { port: 0 },
    { port: 65536 },
    { hostname: "localhost" },
    { hostname: "192.0.2.1" },
    { tls: { rejectUnauthorized: false } },
    { tls: { serverName: "" } },
    { credential: " " },
    { maxPending: 0 },
    { maxFrameBytes: -1 },
    { maxQueuedFrames: 0 },
    { maxQueuedBytes: 1.5 },
    { timeoutMs: 2_147_483_648 },
    { connectTimeoutMs: 0 },
    { frameTimeoutMs: NaN },
  ]) {
    await expect(
      connectTcp({ port: server.port, ...options } as TcpClientOptions),
    ).rejects.toMatchObject({ code: "invalid", indeterminate: false });
  }
  const client = await server.connect();
  expect(server.opens).toBe(1);
  await client.close();
});

it("verifies the CA and name before sending any credential bytes", async () => {
  const { ca, cert, key } = certificates();
  const serverName = "localhost";
  const credential = "ticket";
  for (const tls of [
    { serverName },
    { ca, serverName: "wrong.example" },
    { ca },
  ]) {
    const untrusted = peer({ cert, key });
    await expect(
      connectTcp({ port: untrusted.port, tls, credential }),
    ).rejects.toMatchObject({ code: "tls", indeterminate: false });
    await untrusted.closed;
    expect(untrusted.opens).toBe(1);
    expect(untrusted.bytes).toBe(0);
  }
  const trusted = peer({ cert, key });
  const client = await trusted.connect({ tls: { ca, serverName }, credential });
  const reply = client.call(echo, "secure");
  const frame = await trusted.call();
  trusted.send(result(frame.id, "secure"));
  await expect(reply).resolves.toBe("secure");
});

// Real loopback sockets cannot deterministically stall a specific prefix or dial.
function controlledDial() {
  const handlers = Promise.withResolvers<Bun.SocketHandler<undefined>>();
  const dial = Promise.withResolvers<Bun.Socket>();
  const writes: Uint8Array[] = [];
  let terminated = false;
  let capacity = Infinity;
  const socket = {
    terminate() {
      terminated = true;
    },
    write(bytes: Uint8Array) {
      const accepted = Math.min(capacity, bytes.length);
      capacity -= accepted;
      if (accepted) writes.push(bytes.slice(0, accepted));
      return accepted;
    },
  } as Bun.Socket;
  const spy = vi.spyOn(Bun, "connect").mockImplementation((options) => {
    handlers.resolve(options.socket);
    return dial.promise;
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    socket,
    get terminated() {
      return terminated;
    },
    set capacity(bytes: number) {
      capacity = bytes;
    },
    frames() {
      const frames: RequestFrame[] = [];
      const decoder = createProtocol().request.decoder();
      decoder.push(Buffer.concat(writes), (frame) => frames.push(frame));
      decoder.finish();
      return frames;
    },
    async resolve() {
      dial.resolve(socket);
      await dial.promise;
    },
    async open() {
      const events = await handlers.promise;
      await events.open!(socket);
      dial.resolve(socket);
      return events;
    },
  };
}

it("times out during the dial and terminates a late open without credentials", async () => {
  const dial = controlledDial();
  const connecting = connectTcp({
    port: 1234,
    connectTimeoutMs: 30,
    credential: "ticket",
  });
  await expect(connecting).rejects.toMatchObject({
    code: "timeout",
    indeterminate: false,
  });
  await dial.open();
  expect(dial.terminated).toBe(true);
  expect(dial.frames()).toEqual([]);
});

it("removes a wholly unsent call and finishes a partial frame before cancel", async () => {
  const dial = controlledDial();
  const connecting = connectTcp({ port: 1234 });
  const events = await dial.open();
  const protocol = createProtocol();
  await events.data!(dial.socket, Buffer.from(protocol.response.encode(ready)));
  const client = await connecting;
  const partial = new AbortController();
  const queued = new AbortController();
  dial.capacity = 1;
  const sent = client.call(echo, "partial", { signal: partial.signal });
  const unsent = client.call(echo, "unsent", { signal: queued.signal });
  const other = client.call(echo, "keep");
  queued.abort();
  await expect(unsent).rejects.toMatchObject({
    code: "cancelled",
    indeterminate: false,
  });
  partial.abort();
  await expect(sent).rejects.toMatchObject({
    code: "cancelled",
    indeterminate: true,
  });
  dial.capacity = Infinity;
  await events.drain!(dial.socket);
  const frames = dial.frames();
  expect(frames).toMatchObject([
    { type: "hello" },
    { type: "call", input: "partial" },
    { type: "call", input: "keep" },
    { type: "cancel", id: (frames[1] as CallFrame).id },
  ]);
  const id = (frames[2] as CallFrame).id;
  await events.data!(
    dial.socket,
    Buffer.from(protocol.response.encode(result(id, "kept"))),
  );
  await expect(other).resolves.toBe("kept");
  await client.close();
  expect(dial.terminated).toBe(true);
});

it("keeps other calls alive when a best-effort cancel cannot fit", async () => {
  const dial = controlledDial();
  const connecting = connectTcp({ port: 1234, maxQueuedFrames: 1 });
  const events = await dial.open();
  const protocol = createProtocol();
  await events.data!(dial.socket, Buffer.from(protocol.response.encode(ready)));
  const client = await connecting;
  const controller = new AbortController();
  const first = client.call(echo, "first", { signal: controller.signal });
  dial.capacity = 0;
  const other = client.call(echo, "keep");
  controller.abort();
  await expect(first).rejects.toMatchObject({
    code: "cancelled",
    indeterminate: true,
  });
  dial.capacity = Infinity;
  await events.drain!(dial.socket);
  const frames = dial.frames();
  expect(frames).toMatchObject([
    { type: "hello" },
    { input: "first" },
    { input: "keep" },
  ]);
  const id = (frames[2] as CallFrame).id;
  await events.data!(
    dial.socket,
    Buffer.from(protocol.response.encode(result(id, "kept"))),
  );
  await expect(other).resolves.toBe("kept");
  await client.close();
});

it.each(["internal", "cancelled"] as const)(
  "marks a remote %s as potentially committed",
  async (code) => {
    const server = peer();
    const client = await server.connect();
    const answer = client.call(echo, "reserve", { commandId: "stable" });
    const frame = await server.call();
    server.send({ v: 1, type: "result", id: frame.id, ok: false, code });
    await expect(answer).rejects.toMatchObject({ code, indeterminate: true });
  },
);

it("does not emit an expired queued call when drain beats its timer", async () => {
  const dial = controlledDial();
  const connecting = connectTcp({ port: 1234 });
  const events = await dial.open();
  await events.data!(
    dial.socket,
    Buffer.from(createProtocol().response.encode(ready)),
  );
  const client = await connecting;
  dial.capacity = 0;
  const first = client.call(echo, "expired", { timeoutMs: 100 });
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 200);
  try {
    dial.capacity = Infinity;
    await events.drain!(dial.socket);
    await client.close();
    await expect(first).rejects.toMatchObject({
      code: "timeout",
      indeterminate: false,
    });
    expect(dial.frames()).toEqual([{ v: 1, type: "hello" }]);
  } finally {
    time.mockRestore();
  }
});

it("releases a dial promise that resolves after the timeout before the open event", async () => {
  const dial = controlledDial();
  const connecting = connectTcp({
    port: 1234,
    connectTimeoutMs: 30,
    credential: "ticket",
  });
  await expect(connecting).rejects.toMatchObject({
    code: "timeout",
    indeterminate: false,
  });
  await dial.resolve();
  expect(dial.terminated).toBe(true);
  expect(dial.frames()).toEqual([]);
});

it.each([
  {
    fault: "failed handshake",
    success: false,
    authorized: true,
    error: null,
    name: "localhost",
  },
  {
    fault: "unauthorized socket",
    success: true,
    authorized: false,
    error: null,
    name: "localhost",
  },
  {
    fault: "authorization error",
    success: true,
    authorized: true,
    error: new Error("untrusted"),
    name: "localhost",
  },
  {
    fault: "name mismatch",
    success: true,
    authorized: true,
    error: null,
    name: "wrong.example",
  },
])(
  "never writes credentials on TLS $fault even if open resolves first",
  async ({ success, authorized, error, name }) => {
    const dial = controlledDial();
    const connecting = connectTcp({
      port: 1234,
      tls: { serverName: "localhost" },
      credential: "ticket",
    });
    const events = await dial.open();
    expect(dial.frames()).toEqual([]);
    Object.assign(dial.socket, {
      authorized,
      getPeerCertificate() {
        return { subjectaltname: "DNS:" + name, subject: { CN: name } };
      },
    });
    events.handshake!(dial.socket, success, error);
    await expect(connecting).rejects.toMatchObject({
      code: "tls",
      indeterminate: false,
    });
    expect(dial.terminated).toBe(true);
    expect(dial.frames()).toEqual([]);
  },
);
