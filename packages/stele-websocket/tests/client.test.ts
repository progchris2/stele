import { expect, it, onTestFinished, vi } from "vitest";
import {
  connect,
  type ClientOptions,
  type Method,
} from "stele-websocket/client";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  UpgradeHandshake,
  type OperationContext,
} from "stele-core";
import { decodeRequest, websocket } from "stele-websocket";
import { decodeResponse } from "../src/protocol";

const text = (raw: unknown) => {
  if (typeof raw !== "string") throw new TypeError("Expected text");
  return raw;
};
const method: Method<string, string> = {
  name: "reserve",
  parseInput: text,
  parseOutput: text,
};

function serve(
  receive: (
    peer: Bun.ServerWebSocket<undefined>,
    frame: ReturnType<typeof decodeRequest>,
    connection: number,
  ) => void,
) {
  let connections = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (!server.upgrade(request)) return new Response(null, { status: 400 });
    },
    websocket: {
      open() {
        connections++;
      },
      message(peer, data) {
        receive(peer, decodeRequest(String(data)), connections);
      },
    },
  });
  onTestFinished(() => server.stop(true));
  return async (options: ClientOptions = {}) => {
    const client = await connect(
      new URL(`ws://127.0.0.1:${server.port}/ws`),
      options,
    );
    onTestFinished(() => client.close());
    return client;
  };
}

const result = (id: string, value: unknown) =>
  JSON.stringify({ v: 1, type: "result", id, ok: true, value });
const event = (data: unknown) =>
  JSON.stringify({ v: 1, type: "event", group: "stock", data });
const reconnect = { maxAttempts: 1, delayMs: 0 };

it("never replays a command after losing its reply", async () => {
  let reserveCalls = 0;
  let commandId: string | undefined;
  const joined: number[] = [];
  const resumed = Promise.withResolvers<string>();
  const received: string[] = [];
  const open = serve((peer, frame, connection) => {
    if (frame.type === "join") {
      joined.push(connection);
      if (connection === 2) peer.send(event("before authorization"));
      peer.send(result(frame.id, null));
      if (connection === 2) peer.send(event("new"));
    } else if (frame.type === "call" && frame.operation === "reserve") {
      reserveCalls++;
      commandId = frame.commandId;
      peer.close();
    } else peer.send(result(frame.id, frame.type === "leave" ? null : "ok"));
  });
  const client = await open({ reconnect });
  const leave = await client.subscribe("stock", text, (value) => {
    received.push(value);
    resumed.resolve(value);
  });
  await expect(
    client.call(method, "A", { commandId: "order-7" }),
  ).rejects.toMatchObject({
    code: "indeterminate",
    commandId: "order-7",
  });
  expect(await resumed.promise).toBe("new");
  leave();
  expect(await client.call({ ...method, name: "check" }, "A")).toBe("ok");
  expect(joined).toEqual([1, 2]);
  expect(received).toEqual(["new"]);
  expect(reserveCalls).toBe(1);
  expect(commandId).toBe("order-7");
});

it("keeps a committed write indeterminate when the adapter cannot fit its reply", async () => {
  const effects: string[] = [];
  class Session extends UpgradeHandshake {
    async accept() {
      return {
        principal: { subject: "alice", tenant: "north" },
        expiresAtMs: Date.now() + 60_000,
      };
    }
  }
  class Ledger extends OperationHandler<string, string> {
    async handle(input: string, ctx: OperationContext) {
      if (ctx.operation === "read") return String(effects.length);
      effects.push(input);
      return "receipt".repeat(32);
    }
  }
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [
      websocket({
        name: "stock",
        path: "/ws",
        maxResponseBytes: 96,
        upgrade: { handshake: Session, origins: [], allowMissingOrigin: true },
        operations: ["reserve", "read"].map((name) =>
          operation({ name, parse: text, access: "public", handler: Ledger }),
        ),
      }),
    ],
  });
  await app.listen(0);
  onTestFinished(() => app.stop());
  const client = await connect(new URL(`ws://127.0.0.1:${app.port}/ws`), {
    reconnect,
  });
  onTestFinished(() => client.close());
  await expect(
    client.call(method, "A", { commandId: "order-9" }),
  ).rejects.toMatchObject({
    code: "indeterminate",
    commandId: "order-9",
    cause: { code: "internal" },
  });
  expect(await client.call({ ...method, name: "read" }, "A")).toBe("1");
  expect(effects).toEqual(["A"]);
});

it("distinguishes ambiguous command failures from refusals and read failures", async () => {
  const client = await serve((peer, frame) => {
    if (frame.type === "call")
      peer.send(
        JSON.stringify({
          v: 1,
          type: "result",
          id: frame.id,
          ok: false,
          code: frame.input,
        }),
      );
  })();
  for (const code of ["cancelled", "internal"]) {
    await expect(client.call(method, code)).rejects.toMatchObject({ code });
    await expect(
      client.call(method, code, { commandId: "order-8" }),
    ).rejects.toMatchObject({
      code: "indeterminate",
      commandId: "order-8",
      cause: { code },
    });
  }
  for (const code of ["invalid", "denied", "overloaded", "unavailable"])
    await expect(
      client.call(method, code, { commandId: "order-8" }),
    ).rejects.toMatchObject({ code });
});

it("correlates concurrent calls and ignores unknown or late replies", async () => {
  const ids: string[] = [];
  const sent = Promise.withResolvers<void>();
  const client = await serve((peer, frame) => {
    ids.push(frame.id);
    if (ids.length === 2) sent.resolve();
    if (ids.length === 4) {
      peer.send(result("unknown", "bad"));
      peer.send(result(ids[0]!, "late"));
      peer.send(result(ids[1]!, "late"));
      peer.send(result(ids[3]!, "second"));
      peer.send(result(ids[2]!, "first"));
    }
  })();
  await expect(
    client.call(method, "A", { timeoutMs: 5 }),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  const controller = new AbortController();
  const cancelled = client.call(method, "B", { signal: controller.signal });
  await sent.promise;
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  expect(
    await Promise.all([client.call(method, "C"), client.call(method, "D")]),
  ).toEqual(["first", "second"]);
  expect(new Set(ids).size).toBe(4);
});

it("validates before sending and parses the correlated response", async () => {
  const sent: unknown[] = [];
  const client = await serve((peer, frame) => {
    sent.push(frame);
    peer.send(result(frame.id, 23));
  })();
  for (const timeoutMs of [-1, 0, 0.1, Infinity, NaN, 2 ** 31])
    await expect(client.call(method, "bad", { timeoutMs })).rejects.toThrow(
      RangeError,
    );
  await expect(client.call(method, "bad", { commandId: " " })).rejects.toThrow(
    TypeError,
  );
  await expect(client.call({ ...method, name: "" }, "bad")).rejects.toThrow(
    TypeError,
  );
  await expect(client.call(method, 1 as never)).rejects.toThrow(TypeError);
  await expect(
    client.call(method, "bad", {
      signal: AbortSignal.abort(),
      commandId: "never-sent",
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  for (const input of [{ x: NaN }, { x: undefined }, Symbol(), () => 1]) {
    await expect(
      client.call({ ...method, parseInput: (raw) => raw }, input),
    ).rejects.toThrow(TypeError);
  }
  await expect(
    client.call(
      { ...method, parseInput: (raw) => text(raw).toUpperCase() },
      "a",
    ),
  ).rejects.toThrow(TypeError);
  expect(sent).toEqual([
    {
      v: 1,
      type: "call",
      id: expect.any(String),
      operation: "reserve",
      input: "A",
    },
  ]);
});

it("rejects malformed, ambiguous or non-finite response frames", () => {
  const good = { v: 1, type: "result", id: "r", ok: true, value: null };
  const error = { v: 1, type: "result", id: "r", ok: false, code: "denied" };
  const message = { v: 1, type: "event", group: "stock", data: 2 };
  for (const frame of [good, error, message])
    expect(decodeResponse(JSON.stringify(frame))).toEqual(frame);
  for (const frame of [
    { ...good, id: "" },
    { ...good, v: 2 },
    { ...good, type: "call" },
    { ...good, ok: "true" },
    { ...good, value: undefined },
    { ...good, code: "internal" },
    { ...error, code: "unsupported" },
    { ...error, value: "private" },
    { ...message, data: undefined },
    { ...message, group: "€".repeat(43) },
    { ...message, id: "r" },
    null,
    [],
    "text",
  ])
    expect(() => decodeResponse(JSON.stringify(frame))).toThrow();
  for (const raw of [
    "{",
    result("r", "x").replace('"x"', "1e500"),
    new Uint8Array(),
  ])
    expect(() => decodeResponse(raw)).toThrow();
});

it("marks sent commands indeterminate on local timeout, abort and malformed replies", async () => {
  const abort = new AbortController();
  const client = await serve((peer, frame) => {
    if (frame.type !== "call") return;
    if (frame.input === "abort") abort.abort();
    if (frame.input === "bad") peer.send("{");
  })();
  for (const [commandId, options] of [
    ["timeout", { timeoutMs: 5 }],
    ["abort", { signal: abort.signal }],
    ["bad", {}],
  ] as const) {
    await expect(
      client.call(method, commandId, { ...options, commandId }),
    ).rejects.toMatchObject({ code: "indeterminate", commandId });
  }
  await expect(client.call(method, "after")).rejects.toThrow();
});

it("closes pending calls, joins and sent commands without reconnecting", async () => {
  const waiting = Promise.withResolvers<void>();
  const calls: string[] = [];
  const client = await serve((_peer, frame) => {
    calls.push(frame.type);
    if (calls.length === 3) waiting.resolve();
  })({ reconnect });
  const pending = Promise.allSettled([
    client.call(method, "a"),
    client.call(method, "b", { commandId: "c2" }),
    client.subscribe("stock", text, () => {}),
  ]);
  await waiting.promise;
  await Promise.all([client.close(), client.close()]);
  expect(await pending).toMatchObject([
    { status: "rejected" },
    { status: "rejected", reason: { code: "indeterminate", commandId: "c2" } },
    { status: "rejected" },
  ]);
  await expect(client.call(method, "after")).rejects.toThrow();
});

it("stops a denied resubscription and never leaks unmatched data", async () => {
  const received: string[] = [];
  const denied = Promise.withResolvers<unknown>();
  const client = await serve((peer, frame, connection) => {
    if (frame.type === "join" && connection === 2) {
      peer.send(
        JSON.stringify({
          v: 1,
          type: "result",
          id: frame.id,
          ok: false,
          code: "denied",
        }),
      );
      peer.send(event("after denial"));
    } else if (frame.type === "join") peer.send(result(frame.id, null));
    else if (connection === 1) peer.close();
    else peer.send(result(frame.id, "ready"));
  })({
    reconnect,
    onSubscriptionError: (_group, error) => denied.resolve(error),
  });
  await client.subscribe("stock", text, (value) => received.push(value));
  await expect(client.call(method, "drop")).rejects.toThrow();
  expect(await denied.promise).toMatchObject({ code: "denied" });
  expect(await client.call(method, "check")).toBe("ready");
  expect(received).toEqual([]);
});

it("validates event payloads, leave and join acknowledgements", async () => {
  const received: string[] = [];
  const errors: unknown[] = [];
  const client = await serve((peer, frame) => {
    if (frame.type === "join" && frame.group === "bad")
      return void peer.send(result(frame.id, true));
    if (frame.type === "join") {
      peer.send(result(frame.id, null));
      peer.send(event(42));
    } else if (frame.type === "leave") {
      peer.send(result(frame.id, null));
      peer.send(event("late"));
    } else peer.send(result(frame.id, "ok"));
  })({ onSubscriptionError: (_group, error) => errors.push(error) });
  await expect(client.subscribe("bad", text, () => {})).rejects.toThrow();
  const leave = await client.subscribe("stock", text, (value) =>
    received.push(value),
  );
  await client.call(method, "check");
  leave();
  leave();
  await client.call(method, "check");
  expect(received).toEqual([]);
  expect(errors[0]).toBeInstanceOf(TypeError);
});

it("bounds opt-in retries, including connection failures", async () => {
  const url = new URL("ws://127.0.0.1/");
  let attempts = 0;
  const createSocket = () => {
    attempts++;
    throw new Error("offline");
  };
  await expect(connect(url, { createSocket })).rejects.toThrow();
  expect(attempts).toBe(1);
  await expect(
    connect(url, { createSocket, reconnect: { maxAttempts: 2, delayMs: 0 } }),
  ).rejects.toThrow();
  expect(attempts).toBe(4);
  for (const invalid of [-1, Infinity, NaN, 0.5]) {
    for (const key of ["maxAttempts", "delayMs"])
      await expect(
        connect(url, {
          createSocket,
          reconnect: { ...reconnect, [key]: invalid },
        }),
      ).rejects.toThrow(RangeError);
  }
  expect(attempts).toBe(4);
});

it.each(["close", "abort"])(
  "cancels the reconnect timer on %s",
  async (action) => {
    let attempts = 0;
    const signal = new AbortController();
    const client = await serve((peer) => peer.close())({
      signal: signal.signal,
      reconnect: { maxAttempts: 2, delayMs: 2_000 },
      createSocket(url) {
        attempts++;
        return new WebSocket(url);
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await expect(client.call(method, "drop")).rejects.toThrow();
      expect(vi.getTimerCount()).toBe(1);
      if (action === "abort") signal.abort();
      else await client.close();
      expect(vi.getTimerCount()).toBe(0);
      await vi.runAllTimersAsync();
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("withdraws a timed-out join before the next request and ignores its late acknowledgement", async () => {
  const joined = Promise.withResolvers<void>();
  let id = "";
  const actions: string[] = [];
  const received: string[] = [];
  const client = await serve((peer, frame) => {
    actions.push(frame.type);
    if (frame.type === "join") {
      id = frame.id;
      joined.resolve();
    } else if (frame.type === "leave") {
      peer.send(result(frame.id, null));
      peer.send(result(id, null));
      peer.send(event("late"));
    } else peer.send(result(frame.id, "barrier"));
  })();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const joining = expect(
      client.subscribe("stock", text, (value) => received.push(value)),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    await joined.promise;
    await vi.advanceTimersToNextTimerAsync();
    await joining;
    expect(await client.call(method, "check")).toBe("barrier");
    expect(actions).toEqual(["join", "leave", "call"]);
    expect(received).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("isolates old socket callbacks from the authenticated replacement", async () => {
  let socket!: WebSocket;
  const ready = Promise.withResolvers<void>();
  const received: string[] = [];
  const client = await serve((peer, frame, connection) => {
    if (frame.type === "join") {
      peer.send(result(frame.id, null));
      if (connection === 2) peer.send(event("authorized"));
    } else if (connection === 1) peer.close();
    else peer.send(result(frame.id, "ready"));
  })({
    reconnect,
    createSocket(url) {
      return (socket = new WebSocket(url));
    },
  });
  const first = socket;
  const lateMessage = first.onmessage!;
  const lateClose = first.onclose!;
  await client.subscribe("stock", text, (value) => {
    received.push(value);
    ready.resolve();
  });
  await expect(client.call(method, "drop")).rejects.toThrow();
  await ready.promise;
  lateMessage.call(
    first,
    new MessageEvent("message", { data: event("stale") }),
  );
  lateClose.call(first, new CloseEvent("close"));
  expect(received).toEqual(["authorized"]);
  expect(await client.call(method, "check")).toBe("ready");
});

it("keeps restoring other groups if a subscription error observer throws", async () => {
  const observed = Promise.withResolvers<void>();
  const received: string[] = [];
  const client = await serve((peer, frame, connection) => {
    if (frame.type !== "join") return void peer.close();
    if (connection === 2 && frame.group === "restricted") {
      peer.send(
        JSON.stringify({
          v: 1,
          type: "result",
          id: frame.id,
          ok: false,
          code: "denied",
        }),
      );
      return;
    }
    peer.send(result(frame.id, null));
    if (connection === 2) peer.send(event("authorized"));
  })({
    reconnect,
    onSubscriptionError() {
      throw new Error("observer failure");
    },
  });
  await client.subscribe("restricted", text, () => {});
  await client.subscribe("stock", text, (value) => {
    received.push(value);
    observed.resolve();
  });
  await expect(client.call(method, "drop")).rejects.toThrow();
  await observed.promise;
  expect(received).toEqual(["authorized"]);
});

it("cancels the initial handshake and removes its listeners and timeout", async () => {
  let socket!: WebSocket;
  const controller = new AbortController();
  const open = serve(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const connecting = open({
      reconnect,
      signal: controller.signal,
      createSocket(url) {
        return (socket = new WebSocket(url));
      },
    });
    controller.abort();
    await expect(connecting).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
    for (const listener of [
      socket.onopen,
      socket.onmessage,
      socket.onerror,
      socket.onclose,
    ])
      expect(listener).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("bounds inbound JSON in UTF-8 bytes before parsing the payload", async () => {
  const options = { maxResponseBytes: 96 };
  const client = await serve((peer, frame) => {
    peer.send(result(frame.id, "é".repeat(32)));
  })(options);
  await expect(client.call(method, "A")).rejects.toThrow(RangeError);
  await expect(
    connect(new URL("ws://127.0.0.1/"), { maxResponseBytes: 0 }),
  ).rejects.toThrow(RangeError);
});

it("retires the session when a group departure cannot be confirmed", async () => {
  const failed = Promise.withResolvers<unknown>();
  const client = await serve((peer, frame) => {
    peer.send(result(frame.id, frame.type === "join" ? null : "invalid"));
  })({ onSubscriptionError: (_group, error) => failed.resolve(error) });
  const leave = await client.subscribe("stock", text, () => {});
  leave();
  expect(await failed.promise).toBeInstanceOf(TypeError);
  await expect(client.call(method, "check")).rejects.toMatchObject({
    code: "disconnected",
  });
});
