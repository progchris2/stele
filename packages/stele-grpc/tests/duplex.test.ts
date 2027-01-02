import { once } from "node:events";
import { createServer } from "node:http2";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  OperationError,
  StreamHandler,
  streamOperation,
  type OperationContext,
  type OperationStream,
} from "stele-core";
import { bidi, clientStream, rpcMethod, messageCodec } from "stele-grpc";
import {
  connectGrpc,
  type BidiCall,
  type GrpcClientOptions,
} from "stele-grpc/client";
import { reserve } from "../examples/inventory";
import { checkStock } from "../examples/check-stock";
import { countStock } from "../examples/count-stock";
import {
  Inventory,
  StockQuerySchema,
} from "../examples/generated/inventory_pb";
import {
  ReservationClient,
  reservationDemo,
  checkOperation,
  countOperation,
} from "../examples/reservation";
import {
  watchStock,
  type StockQuery,
  type StockLevel,
} from "../examples/watch-stock";
import {
  hostname,
  fixture,
  grant,
  level,
  frame,
  rpc,
  send,
  success,
} from "./fixture";

it("reads replies while input remains open", async () => {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  onTestFinished(() => service.stop().finally(() => app.stop()));
  await app.listen(0);
  const options = { credential: "Bearer alice" };
  const query = { sku: "A" };
  const call = service.inventory.checkStock(options);
  const replies = call.responses[Symbol.asyncIterator]();
  const first = replies.next();
  await call.send(query);
  expect(await first).toEqual({
    done: false,
    value: { ...query, available: 1, revision: 0n },
  });
  await service.inventory.reserve({ ...query, quantity: 1 }, options);
  await call.send(query);
  await Promise.all([call.end(), call.end()]);
  await expect(call.send(query)).rejects.toThrow();
  expect(await replies.next()).toEqual({
    done: false,
    value: { ...query, available: 0, revision: 1n },
  });
  expect((await replies.next()).done).toBe(true);
});

it("rejects crossed streaming cardinalities at declaration and at call time", async () => {
  expect(() => bidi(countStock as never, checkOperation)).toThrow();
  expect(() => clientStream(checkStock as never, countOperation)).toThrow();
  const client = await connectGrpc({ port: 42 });
  onTestFinished(() => client.close());
  await expect(
    client.clientStream(checkStock as never, (async function* () {})()),
  ).rejects.toMatchObject({ status: 3 });
  await expect(
    Array.fromAsync(client.bidi(watchStock as never).responses),
  ).rejects.toMatchObject({ status: 3 });
});

it("cancels a blocked write and waiting read without a peer window update", async () => {
  const received = Promise.withResolvers<void>();
  const server = createServer((req) => {
    req.pause();
    received.resolve();
  });
  server.listen(0, hostname);
  await once(server, "listening");
  const client = await connectGrpc({
    port: (server.address() as AddressInfo).port,
    maxMessageBytes: 2 * 1024 * 1024,
    maxQueuedBytes: 2 * 1024 * 1024,
    maxQueuedMessages: 1,
  });
  onTestFinished(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const large = rpcMethod(
    Inventory.method.checkStock,
    messageCodec(StockQuerySchema, {
      parse: (raw) => raw as { sku: string },
      fromMessage: ({ sku }) => ({ sku }),
      toMessage: (value) => value,
    }),
    watchStock.output,
  );
  const call = client.bidi(large);
  const write = call.send({ sku: "A".repeat(1024 * 1024) });
  const read = call.responses[Symbol.asyncIterator]().next();
  await received.promise;
  await expect(call.send({ sku: "B" })).rejects.toMatchObject({ status: 8 });
  const end = call.end();
  call.cancel();
  call.cancel();
  for (const pending of [write, read, end])
    await expect(pending).rejects.toMatchObject({ status: 1 });
});

async function echo(maxQueuedBytes = 256 * 1024) {
  const calls: OperationContext[] = [];
  class Echo extends StreamHandler<StockQuery, StockLevel> {
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const { sku } of call.input) {
        calls.push(ctx);
        await call.send({ ...level, sku: sku + ctx.principal?.subject });
      }
    }
  }
  const route = bidi(
    checkStock,
    streamOperation<StockQuery, StockLevel>({
      name: "echo",
      parse: checkStock.input.parse,
      access: "public",
      handler: Echo,
    }),
  );
  const server = fixture({
    extraRoutes: [route],
    authenticate: async (token) => grant(token),
  });
  await server.app.listen();
  const client = await connectGrpc({ port: server.ports[0]!, maxQueuedBytes });
  onTestFinished(() => client.close());
  return { client, server, calls };
}

it("keeps FAILED_PRECONDITION after end and successful completion", async () => {
  const { client } = await echo();
  const call = client.bidi(checkStock, { credential: "X" });
  const query = { sku: "A" };
  await call.send(query);
  await expect(call.send({ sku: "" })).rejects.toMatchObject({
    status: 3,
    indeterminate: false,
  });
  await call.end();
  const closed = { status: 9, indeterminate: false };
  await expect(call.send(query)).rejects.toMatchObject(closed);
  expect(await Array.fromAsync(call.responses)).toEqual([
    { ...level, sku: "AX" },
  ]);
  await call.end();
  await expect(call.send(query)).rejects.toMatchObject(closed);
});

function denyQueries() {
  class Deny extends StreamHandler<StockQuery, StockLevel> {
    async handle(call: OperationStream<StockQuery, StockLevel>) {
      for await (const _ of call.input) throw new OperationError("denied");
    }
  }
  return bidi(
    checkStock,
    streamOperation<StockQuery, StockLevel>({
      name: "denyQueries",
      parse: checkStock.input.parse,
      access: "public",
      handler: Deny,
    }),
  );
}

it("keeps a duplex refusal indeterminate after a write even without replies", async () => {
  const server = fixture({ extraRoutes: [denyQueries()] });
  await server.app.listen();
  const client = await connectGrpc({ port: server.ports[0]! });
  onTestFinished(() => client.close());
  const call = client.bidi(checkStock);
  await call.send({ sku: "A" });
  await expect(Array.fromAsync(call.responses)).rejects.toMatchObject({
    status: 7,
    indeterminate: true,
  });
});

it("rejects a partial prefix outside the queue budget but accepts empty streams", async () => {
  const server = fixture({
    extraRoutes: [denyQueries()],
    maxQueuedBytes: 1,
    streamTimeoutMs: 500,
  });
  const session = await server.open();
  const headers = { ":path": checkStock.path };
  const partial = rpc(session, headers);
  partial.stream.write(Buffer.alloc(4));
  await partial.result(8);
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
  expect(await send(session, 0, headers, Buffer.alloc(0))).toHaveLength(0);
});

it("isolates credentials, captures queued inputs and never forwards command ids on duplex queries", async () => {
  const { client, server, calls } = await echo();
  const options = {
    credential: "X",
    correlationId: "first",
    commandId: "ignored",
  };
  const input = { sku: "A" };
  const first = client.bidi(checkStock, options);
  const a = first.send(input);
  options.credential = "Y";
  options.correlationId = "second";
  input.sku = "B";
  const second = client.bidi(checkStock, options);
  await Promise.all([
    a,
    first.send(input),
    second.send(input),
    first.end(),
    second.end(),
  ]);
  const results = await Promise.all([
    Array.fromAsync(first.responses),
    Array.fromAsync(second.responses),
  ]);
  expect(results.map((items) => items.map((item) => item.sku))).toEqual([
    ["AX", "BX"],
    ["BY"],
  ]);
  expect(calls.map((ctx) => ctx.commandId)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(calls.map((ctx) => ctx.correlationId).sort()).toEqual([
    "first",
    "first",
    "second",
  ]);
  expect(new Set(calls.map((ctx) => ctx.id)).size).toBe(2);
  server.metric("active_sessions", 1);
});

it("releases a paused input on iterator return and keeps a neighbour usable", async () => {
  const { client, server, calls } = await echo();
  const options = { credential: "X" };
  const call = client.bidi(checkStock, options);
  const iterator = call.responses[Symbol.asyncIterator]();
  await call.send({ sku: "A" });
  expect((await iterator.next()).value.sku).toBe("AX");
  const pending = iterator.next();
  await iterator.return!();
  expect((await pending).done).toBe(true);
  await expect(call.send({ sku: "B" })).rejects.toMatchObject({ status: 1 });
  const next = client.bidi(checkStock, options);
  await next.end();
  expect(await Array.fromAsync(next.responses)).toEqual([]);
  await vi.waitFor(() =>
    expect(server.app.metrics).toContain(
      'stele_operation_active{transport="test"} 0\n',
    ),
  );
  expect(calls[0]!.signal.aborted).toBe(true);
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
});

it("bounds pending request bytes before a shared connection opens", async () => {
  const { client } = await echo(48);
  const call = client.bidi(checkStock, { credential: "X" });
  const writes = [
    call.send({ sku: "A".repeat(17) }),
    call.send({ sku: "B".repeat(17) }),
  ];
  await expect(call.send({ sku: "D" })).rejects.toMatchObject({ status: 8 });
  await Promise.all(writes);
  call.cancel();
  await expect(Array.fromAsync(call.responses)).rejects.toMatchObject({
    status: 1,
  });
});

it("delivers an authorized reply and then exactly one refusal for the next query", async () => {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  await app.listen(0);
  const client = await connectGrpc({ port });
  onTestFinished(() => client.close().finally(() => app.stop()));
  const call = client.bidi(checkStock, { credential: "Bearer alice" });
  const items = call.responses[Symbol.asyncIterator]();
  await call.send({ sku: "A" });
  expect((await items.next()).value.available).toBe(1);
  await call.send({ sku: "B" });
  await expect(items.next()).rejects.toMatchObject({ status: 7 });
  expect((await items.next()).done).toBe(true);
});

it("cancels the generated reader and queued writes while the shared channel is still opening", async () => {
  const opening = Promise.withResolvers<void>();
  const { client } = await echo();
  const service = new ReservationClient(async () => {
    await opening.promise;
    return client;
  });
  onTestFinished(() => {
    opening.resolve();
    return service.stop();
  });
  const queued = service.inventory.checkStock({ credential: "X" });
  const write = queued.send({ sku: "A" });
  const read = queued.responses[Symbol.asyncIterator]().next();
  const end = queued.end();
  queued.cancel();
  for (const pending of [write, read, end])
    await expect(pending).rejects.toMatchObject({ status: 1 });
  const options = { credential: "Y" };
  const query = { sku: "A" };
  const neighbour = service.inventory.checkStock(options);
  const sent = neighbour.send(query);
  query.sku = "B";
  options.credential = "Z";
  opening.resolve();
  await sent;
  await neighbour.end();
  expect(await Array.fromAsync(neighbour.responses)).toEqual([
    { ...level, sku: "AY" },
  ]);
});

async function duplexPeer(
  reply: Buffer,
  settings: Partial<GrpcClientOptions> = {},
) {
  const received: Buffer[] = [];
  const server = createServer((req, res) => {
    req.on("data", (chunk: Buffer) => received.push(chunk));
    req.once("end", () => {
      if (req.aborted) return;
      res.writeHead(200, { "content-type": "application/grpc" });
      res.addTrailers({ "grpc-status": "0" });
      res.end(
        req.url === reserve.path
          ? frame(reserve.output.encode(success))
          : reply,
      );
    });
  });
  server.listen(0, hostname);
  await once(server, "listening");
  const client = await connectGrpc({
    port: (server.address() as AddressInfo).port,
    ...settings,
  });
  onTestFinished(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { client, received };
}

function whileParsing(hook: (sku: string) => void) {
  return rpcMethod(
    Inventory.method.checkStock,
    messageCodec(StockQuerySchema, {
      parse(raw) {
        const query = checkStock.input.parse(raw);
        hook(query.sku);
        return query;
      },
      fromMessage: ({ sku }) => ({ sku }),
      toMessage: (value) => value,
    }),
    checkStock.output,
  );
}

it("blocks a reentrant send before it can exceed both quotas or reorder messages", async () => {
  const { client, received } = await duplexPeer(Buffer.alloc(0), {
    maxQueuedMessages: 1,
    maxQueuedBytes: 8,
  });
  let nested: Promise<void> | undefined;
  const call: BidiCall<StockQuery, StockLevel> = client.bidi(
    whileParsing((sku) => {
      if (sku === "A") nested = call.send({ sku: "B" });
    }),
  );
  const first = call.send({ sku: "A" });
  const results = await Promise.allSettled([first, nested!]);
  await call.end();
  await Array.fromAsync(call.responses);
  expect(results).toMatchObject([
    { status: "fulfilled" },
    { status: "rejected", reason: { status: 8 } },
  ]);
  expect(Buffer.concat(received)).toEqual(
    frame(checkStock.input.encode({ sku: "A" })),
  );
});

it.each(["end", "cancel"] as const)(
  "rechecks %s during input validation before enqueueing",
  async (mode) => {
    const { client, received } = await duplexPeer(Buffer.alloc(0));
    const parsed: string[] = [];
    let ending: Promise<void> | undefined;
    const call: BidiCall<StockQuery, StockLevel> = client.bidi(
      whileParsing((sku) => {
        parsed.push(sku);
        if (mode === "cancel") call.cancel();
        else ending = call.end();
      }),
    );
    const sent = call.send({ sku: "A" });
    const after = call.send({ sku: "B" });
    const status = mode === "cancel" ? 1 : 9;
    for (const result of await Promise.allSettled([sent, after]))
      expect(result).toMatchObject({ status: "rejected", reason: { status } });
    if (mode === "end") {
      await ending;
      expect(await Array.fromAsync(call.responses)).toEqual([]);
    } else {
      await expect(Array.fromAsync(call.responses)).rejects.toMatchObject({
        status: 1,
      });
    }
    expect(parsed).toEqual(["A"]);
    expect(Buffer.concat(received)).toHaveLength(0);
  },
);

it.each(["before", "during"] as const)(
  "honours local cancellation %s final decode after OK trailers",
  async (timing) => {
    const { client } = await duplexPeer(
      frame(checkStock.output.encode(level)),
      { maxInFlight: 1 },
    );
    let decoded = 0;
    const method = {
      ...checkStock,
      output: {
        ...checkStock.output,
        decode(bytes: Uint8Array) {
          decoded++;
          if (timing === "during") call.cancel();
          return checkStock.output.decode(bytes);
        },
      },
    };
    const call: BidiCall<StockQuery, StockLevel> = client.bidi(method);
    const items = call.responses[Symbol.asyncIterator]();
    await call.send({ sku: "A" });
    await call.end();
    // Only the terminal status releases the client's sole network slot.
    await vi.waitFor(async () => {
      expect(await client.unary(reserve, { sku: "A", quantity: 1 })).toEqual(
        success,
      );
    });
    if (timing === "before") call.cancel();
    await expect(items.next()).rejects.toMatchObject({ status: 1 });
    expect(decoded).toBe(timing === "before" ? 0 : 1);
    expect((await items.next()).done).toBe(true);
  },
);
