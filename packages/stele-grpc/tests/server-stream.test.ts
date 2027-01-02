import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http2";
import { expect, it, onTestFinished, vi } from "vitest";
import { OperationError, type TransportHost } from "stele-core";
import { connectGrpc } from "stele-grpc/client";
import { reserve } from "../examples/inventory";
import { grpc, serverStream, unary } from "stele-grpc";
import { watchStock } from "../examples/watch-stock";
import {
  watchOperation,
  reserveOperation,
  ReservationClient,
  reservationDemo,
} from "../examples/reservation";
import { certificates } from "../../stele-tcp/tests/certificates";
import {
  defaults,
  hostname,
  fixture,
  frame,
  grant,
  rpc,
  send,
  level,
  streaming,
  success,
  watch,
} from "./fixture";

const query = { sku: "A" };
async function connect(server: ReturnType<typeof streaming>) {
  await server.app.listen();
  const client = await connectGrpc({ port: server.ports.at(-1)! });
  onTestFinished(() => client.close());
  return client;
}

it("keeps non-OK trailers after valid messages", async () => {
  const client = await connect(
    streaming(async (call) => {
      for await (const input of call.input) {
        expect(input).toEqual(query);
        await call.send(level);
        await call.send({ ...level, available: 1 });
        throw new OperationError("denied");
      }
    }),
  );
  const items = client.serverStream(watch, query)[Symbol.asyncIterator]();
  expect(await items.next()).toEqual({ done: false, value: level });
  expect(await items.next()).toEqual({
    done: false,
    value: { ...level, available: 1 },
  });
  await expect(items.next()).rejects.toMatchObject({
    status: 7,
    indeterminate: true,
  });
});

it("cancels the subscription on break without closing its neighbour", async () => {
  const cancelled = Promise.withResolvers<boolean>();
  const client = await connect(
    streaming(async (call, ctx) => {
      for await (const _ of call.input) {
        try {
          await call.send(level);
          await waitForAbort(ctx.signal);
        } finally {
          cancelled.resolve(ctx.signal.aborted);
        }
      }
    }),
  );
  for await (const item of client.serverStream(watch, query)) {
    expect(item).toEqual(level);
    break;
  }
  expect(await cancelled.promise).toBe(true);
  await expect(
    client.unary(reserve, { ...query, quantity: 1 }),
  ).resolves.toEqual(success);
});

it("validates the query, stock level and full unsigned revision range", async () => {
  const max = { ...level, revision: 0xffff_ffff_ffff_ffffn };
  expect(watchStock.output.decode(watchStock.output.encode(max))).toEqual(max);
  expect(() =>
    watchStock.input.encode({ ...query, tenant: "north" } as never),
  ).toThrow();
  for (const bad of [
    { revision: 1n << 64n },
    { revision: -1n },
    { revision: 42 },
    { available: 0x1_0000_0000 },
    { available: -1 },
    { sku: "" },
  ])
    expect(() =>
      watchStock.output.encode({ ...level, ...bad } as never),
    ).toThrow();
  for (const suffix of [
    [24, ...Array(9).fill(128), 2],
    [16, 128, 128, 128, 128, 16],
    [26, 0],
  ])
    expect(() =>
      watchStock.output.decode(Uint8Array.from([10, 1, 65, ...suffix])),
    ).toThrow();
});

it("settles a pending read and stays done after return()", async () => {
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const client = await connect(
    streaming(async (call, ctx) => {
      for await (const _ of call.input) {
        started.resolve();
        await waitForAbort(ctx.signal);
        closed.resolve();
      }
    }),
  );
  const items = client.serverStream(watch, query)[Symbol.asyncIterator]();
  const read = items.next();
  await started.promise;
  await items.return!();
  expect((await read).done).toBe(true);
  await closed.promise;
  expect((await items.next()).done).toBe(true);
});

function waitForAbort(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

it("snapshots the query and credentials per stream on the same connection", async () => {
  const server = streaming(
    async (call, ctx) => {
      for await (const { sku } of call.input)
        await call.send({ ...level, sku: sku + ctx.principal?.subject });
    },
    { authenticate: async (token) => grant(token) },
  );
  const client = await connect(server);
  const input = { sku: "A" };
  const options = { credential: "A" };
  const a = client.serverStream(watch, input, options);
  input.sku = "B";
  options.credential = "B";
  const b = client.serverStream(watch, input, options);
  const outputs = await Promise.all([Array.fromAsync(a), Array.fromAsync(b)]);
  expect(outputs.map((items) => items[0]!.sku)).toEqual(["AA", "BB"]);
  server.metric("active_sessions", 1);
});

it.each(["access", "deadline", "caller", "shutdown"] as const)(
  "interrupts a waiting subscription on %s",
  async (mode) => {
    const ended = Promise.withResolvers<boolean>();
    const server = streaming(
      async (call, ctx) => {
        for await (const _ of call.input) {
          try {
            await call.send(level);
            await waitForAbort(ctx.signal);
          } finally {
            ended.resolve(ctx.signal.aborted);
          }
        }
      },
      {
        streamTimeoutMs: mode === "deadline" ? 150 : 5_000,
        authenticate: async () =>
          grant("alice", Date.now() + (mode === "access" ? 150 : 10_000)),
      },
    );
    const signal = new AbortController();
    const client = await connect(server);
    const items = client
      .serverStream(watch, query, {
        credential: "alice",
        signal: signal.signal,
      })
      [Symbol.asyncIterator]();
    expect((await items.next()).value).toEqual(level);
    const read = expect(items.next()).rejects.toMatchObject({
      status: { access: 16, deadline: 4, caller: 1, shutdown: 14 }[mode],
    });
    if (mode === "caller") signal.abort();
    if (mode === "shutdown") await server.app.stop();
    await read;
    expect(await ended.promise).toBe(true);
  },
);

it("enforces single input before dispatch and refuses an early output", async () => {
  let entered = 0;
  const server = streaming(async (call) => {
    entered++;
    await call.send(level);
  });
  const peer = await server.open();
  const data = frame(watch.input.encode(query));
  const fields = { ":path": watch.path };
  await send(peer, 3, fields, Buffer.alloc(0));
  await send(peer, 3, fields, Buffer.concat([data, data]));
  expect(entered).toBe(0);
  await send(peer, 7, fields, data);
  expect(entered).toBe(1);
});

it("shares stock and one channel across generated unary and stream methods", async () => {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  onTestFinished(() => service.stop().finally(() => app.stop()));
  await app.listen(0);
  const { inventory } = service;
  const north = inventory
    .watchStock(query, { credential: "Bearer alice" })
    [Symbol.asyncIterator]();
  expect((await north.next()).value).toEqual({
    ...query,
    available: 1,
    revision: 0n,
  });
  await inventory.reserve(
    { ...query, quantity: 1 },
    { credential: "Bearer carol" },
  );
  await inventory.reserve(
    { ...query, quantity: 1 },
    { credential: "Bearer bob" },
  );
  expect((await north.next()).value).toEqual({
    ...query,
    available: 0,
    revision: 1n,
  });
  await north.return!();
  const denied = inventory
    .watchStock({ sku: "B" }, { credential: "Bearer alice" })
    [Symbol.asyncIterator]();
  await expect(denied.next()).rejects.toMatchObject({ status: 7 });
});

it("rejects crossed cardinalities at registration, configuration and call time", async () => {
  expect(() => serverStream(reserve as never, watchOperation)).toThrow();
  expect(() => unary(reserve, watchOperation as never)).toThrow();
  expect(() => serverStream(watchStock, reserveOperation as never)).toThrow();
  expect(() =>
    grpc({
      ...defaults,
      routes: [{ method: watchStock, binding: reserveOperation } as never],
    }),
  ).toThrow();
  const client = await connect(streaming(async () => {}));
  await expect(
    client
      .serverStream(reserve as never, query)
      [Symbol.asyncIterator]()
      .next(),
  ).rejects.toMatchObject({ status: 3, indeterminate: false });
  await expect(client.unary(watchStock as never, query)).rejects.toMatchObject({
    status: 3,
    indeterminate: false,
  });
});

it("requires host.dispatchStream at open only for streaming routes", async () => {
  const host: TransportHost = {
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    accepting: () => true,
    dispatch: async () => undefined,
    fatal: () => {},
  };
  const plain = grpc({
    ...defaults,
    routes: [unary(reserve, reserveOperation)],
  }).create(host);
  await plain.open();
  await plain.close();
  const stream = grpc({
    ...defaults,
    routes: [serverStream(watchStock, watchOperation)],
  }).create(host);
  await expect(stream.open()).rejects.toThrow(/dispatchStream/);
  await stream.close();
});

it("unblocks a handler that waits for cancellation after a failed codec", async () => {
  const stopped = Promise.withResolvers<boolean>();
  const method = watchStock;
  const server = streaming(
    async (call, ctx) => {
      for await (const _ of call.input) {
        try {
          await call.send({ ...level, available: -1 });
        } catch {
          await waitForAbort(ctx.signal);
          stopped.resolve(ctx.signal.aborted);
        }
      }
    },
    { streamTimeoutMs: 200 },
    method,
  );
  await send(
    await server.open(),
    13,
    { ":path": method.path },
    frame(watch.input.encode(query)),
  );
  expect(await stopped.promise).toBe(true);
});

it("rejects a malformed remote response after an accepted stock level", async () => {
  const client = await connect(
    streaming(async (call) => {
      for await (const _ of call.input) {
        await call.send(level);
        await call.send({ ...level, sku: "" });
      }
    }),
  );
  const items = client.serverStream(watchStock, query)[Symbol.asyncIterator]();
  expect((await items.next()).value).toEqual(level);
  await expect(items.next()).rejects.toMatchObject({
    status: 13,
    indeterminate: true,
  });
});

it("authenticates streams only after a trusted TLS handshake", async () => {
  const { ca, cert, key } = certificates();
  const credentials: string[] = [];
  const server = streaming(
    async (call) => {
      for await (const _ of call.input) await call.send(level);
    },
    {
      tls: { cert, key },
      authenticate: async (token) => {
        credentials.push(token);
        return grant(token);
      },
    },
  );
  await server.app.listen();
  const port = server.ports[0]!;
  for (const serverName of ["invalid.example", "localhost"]) {
    const client = await connectGrpc({ port, tls: { ca, serverName } });
    try {
      const items = client.serverStream(watch, query, {
        credential: "private",
      });
      if (serverName === "localhost")
        expect(await Array.fromAsync(items)).toEqual([level]);
      else {
        await expect(Array.fromAsync(items)).rejects.toMatchObject({
          status: 14,
          indeterminate: false,
        });
        expect(credentials).toEqual([]);
      }
    } finally {
      await client.close();
    }
  }
  expect(credentials).toEqual(["private"]);
});

it("applies separate total stream and unary defaults on every run", async () => {
  const budgets: number[] = [];
  const server = streaming(async (call, ctx) => {
    for await (const _ of call.input)
      budgets.push(ctx.deadlineMs! - Date.now());
  });
  for (let run = 0; run < 2; run++) {
    await server.app.listen();
    const client = await connectGrpc({ port: server.ports.at(-1)! });
    try {
      expect(await Array.fromAsync(client.serverStream(watch, query))).toEqual(
        [],
      );
      await client.unary(reserve, { ...query, quantity: 1 });
      expect(budgets[run]).toBeGreaterThan(55_000);
      expect(budgets[run]).toBeLessThanOrEqual(60_000);
      expect(server.calls[run]!.deadlineMs! - Date.now()).toBeLessThanOrEqual(
        5_000,
      );
    } finally {
      await client.close();
      await server.app.stop();
    }
    expect(server.app.hasPendingWork()).toBe(false);
  }
});

it("bounds a stalled request through access expiry", async () => {
  let entered = false;
  const server = streaming(
    async () => {
      entered = true;
    },
    { authenticate: async () => grant("alice", Date.now() + 150) },
  );
  const call = rpc(await server.open(), {
    ":path": watch.path,
    authorization: "valid",
  });
  call.stream.write(Buffer.from([0, 0]));
  await call.result(16);
  expect(entered).toBe(false);
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
});

it("rejects a denied tenant before exposing the first level", async () => {
  const server = fixture({
    authenticate: async () => ({
      principal: { tenant: "south", subject: "alice" },
      expiresAtMs: Date.now() + 1000,
    }),
    routes: [serverStream(watchStock, watchOperation)],
  });
  const client = await connect(server);
  const items = client.serverStream(watchStock, query, {
    credential: "wrong account",
  });
  await expect(Array.fromAsync(items)).rejects.toMatchObject({
    status: 7,
    indeterminate: false,
  });
});

it("suppresses a level when the parent aborts during response validation", async () => {
  const parent = new AbortController();
  const client = await connect(
    streaming(async (call, ctx) => {
      for await (const _ of call.input) {
        await call.send(level);
        await waitForAbort(ctx.signal);
      }
    }),
  );
  const method = {
    ...watchStock,
    output: {
      ...watchStock.output,
      decode(bytes: Uint8Array) {
        const accepted = watchStock.output.decode(bytes);
        parent.abort();
        return accepted;
      },
    },
  };
  const items = client
    .serverStream(method, query, { signal: parent.signal })
    [Symbol.asyncIterator]();
  await expect(items.next()).rejects.toMatchObject({ status: 1 });
});

async function bufferedPeer(overflow = false) {
  const block = frame(watchStock.output.encode(level));
  const requests: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.once("end", () => {
      res.writeHead(200, { "content-type": "application/grpc" });
      res.addTrailers({ "grpc-status": "0" });
      if (req.url === reserve.path)
        return res.end(frame(reserve.output.encode(success)));
      requests.push(req.headers);
      res.end(Buffer.concat(overflow ? [block, block, block] : [block, block]));
    });
  });
  server.listen(0, hostname);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const client = await connectGrpc({
    port: address.port,
    maxInFlight: 1,
    maxQueuedMessages: 2,
  });
  onTestFinished(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { client, requests };
}

it.each([
  ["trailers", "before"],
  ["trailers", "during"],
  ["overflow", "before"],
  ["overflow", "during"],
] as const)(
  "checks parent cancellation after %s %s queued validation",
  async (end, timing) => {
    const { client } = await bufferedPeer(end === "overflow");
    const parent = new AbortController();
    let decoded = 0;
    const method = {
      ...watchStock,
      output: {
        ...watchStock.output,
        decode(bytes: Uint8Array) {
          decoded++;
          if (timing === "during") parent.abort();
          return watchStock.output.decode(bytes);
        },
      },
    };
    const events = client
      .serverStream(method, query, { signal: parent.signal })
      [Symbol.asyncIterator]();
    // The only network slot must be free while both encoded events await a reader.
    await vi.waitFor(async () => {
      expect(await client.unary(reserve, { ...query, quantity: 1 })).toEqual(
        success,
      );
    });
    if (timing === "before") parent.abort();
    await expect(events.next()).rejects.toMatchObject({ status: 1 });
    expect(decoded).toBe(timing === "before" ? 0 : 1);
    expect((await events.next()).done).toBe(true);
  },
);

it("rejects only a concurrent read on a generated subscription", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const server = streaming(async (call, ctx) => {
    for await (const _ of call.input) {
      entered.resolve();
      await release.promise;
      await call.send(level);
      await call.send({ ...level, available: 1 });
      await waitForAbort(ctx.signal);
      closed.resolve();
    }
  });
  await server.app.listen();
  const service = new ReservationClient(() =>
    connectGrpc({ port: server.ports[0]! }),
  );
  onTestFinished(() => service.stop());
  const events = service.inventory.watchStock(query)[Symbol.asyncIterator]();
  const first = events.next();
  try {
    await entered.promise;
    await expect(events.next()).rejects.toMatchObject({
      status: 8,
      indeterminate: false,
    });
    release.resolve();
    expect((await first).value).toEqual(level);
    expect((await events.next()).value).toEqual({ ...level, available: 1 });
  } finally {
    release.resolve();
    await events.return!();
  }
  await closed.promise;
  expect((await events.next()).done).toBe(true);
});

it("keeps correlation and restricts command IDs to authenticated unary operations", async () => {
  const observed: unknown[] = [];
  const server = streaming(
    async (call, ctx) => {
      for await (const _ of call.input)
        observed.push([
          ctx.principal?.subject,
          ctx.correlationId,
          ctx.commandId,
        ]);
    },
    { authenticate: async (credential) => grant(credential) },
  );
  const peer = await server.open();
  const fields = {
    authorization: "alice",
    "x-correlation-id": "trace",
    "x-command-id": "operation",
  };
  await send(
    peer,
    0,
    { ...fields, ":path": watchStock.path },
    frame(watchStock.input.encode(query)),
  );
  await send(peer, 0, fields);
  expect(server.calls[0]).toMatchObject({
    correlationId: "trace",
    commandId: "operation",
  });
  expect(observed).toEqual([["alice", "trace", undefined]]);
});

it("validates and omits command IDs on outgoing subscriptions", async () => {
  const { client, requests } = await bufferedPeer();
  const options = {
    credential: "alice",
    correlationId: "trace",
    commandId: "operation",
  };
  await expect(
    Array.fromAsync(
      client.serverStream(watchStock, query, { ...options, commandId: "a,b" }),
    ),
  ).rejects.toMatchObject({ status: 3, indeterminate: false });
  expect(
    await Array.fromAsync(client.serverStream(watchStock, query, options)),
  ).toEqual([level, level]);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    authorization: "alice",
    "x-correlation-id": "trace",
  });
  expect(requests[0]!["x-command-id"]).toBeUndefined();
});
