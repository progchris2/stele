import { once } from "node:events";
import { createServer } from "node:http2";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import {
  OperationPolicy,
  StreamHandler,
  streamOperation,
  type OperationStream,
} from "stele-core";
import { clientStream } from "stele-grpc";
import { connectGrpc } from "stele-grpc/client";
import {
  countStock,
  addQuantity,
  type CountLine,
  type CountSummary,
} from "../examples/count-stock";
import { ReservationClient, reservationDemo } from "../examples/reservation";
import { fixture, frame, grant, hostname, rpc, send, request } from "./fixture";

async function inventory() {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  onTestFinished(() => service.stop().finally(() => app.stop()));
  await app.listen(0);
  return service.inventory;
}

const options = { credential: "Bearer alice" };
async function* lines(...quantities: number[]) {
  for (const quantity of quantities) yield { sku: "A", quantity };
}

it("returns one total after half-close", async () => {
  const client = await inventory();
  const waiting = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  async function* input() {
    yield* lines(2, 3, 5);
    waiting.resolve();
    await finish.promise;
  }
  let settled = false;
  const total = client.countStock(input(), options).finally(() => {
    settled = true;
  });
  await waiting.promise;
  expect(settled).toBe(false);
  finish.resolve();
  await expect(total).resolves.toEqual({ total: 10n });
  await expect(client.countStock(lines(), options)).resolves.toEqual({
    total: 0n,
  });
});

it("checks access for every count line and at opening for empty streams", async () => {
  const client = await inventory();
  async function* denied() {
    yield* lines(1);
    yield { sku: "B", quantity: 3 };
  }
  await expect(client.countStock(denied(), options)).rejects.toMatchObject({
    status: 7,
  });
  await expect(client.countStock(lines())).rejects.toMatchObject({
    status: 16,
  });
  await expect(client.countStock(lines(1, 0), options)).rejects.toMatchObject({
    status: 3,
  });
  await expect(client.countStock(lines(0), options)).rejects.toMatchObject({
    status: 3,
    indeterminate: false,
  });
});

it.each([
  ["local validation", { sku: "A", quantity: 0 }, 3],
  ["remote policy", { sku: "B", quantity: 1 }, 7],
] as const)(
  "keeps a count indeterminate when %s rejects a line after a committed effect",
  async (_reason, second, status) => {
    const applied = Promise.withResolvers<void>();
    const effects: CountLine[] = [];
    class Open extends OperationPolicy<void> {
      async allows() {
        return true;
      }
    }
    class AllowA extends OperationPolicy<CountLine> {
      async allows(line: CountLine) {
        return line.sku === "A";
      }
    }
    class Count extends StreamHandler<CountLine, CountSummary> {
      async handle(call: OperationStream<CountLine, CountSummary>) {
        for await (const line of call.input) {
          effects.push(line);
          applied.resolve();
        }
        await call.send({ total: BigInt(effects.length) });
      }
    }
    const route = clientStream(
      countStock,
      streamOperation<CountLine, CountSummary>({
        name: "count",
        parse: countStock.input.parse,
        access: { open: Open, message: AllowA },
        handler: Count,
      }),
    );
    const server = fixture({
      extraRoutes: [route],
      authenticate: async () => grant(),
    });
    await server.app.listen();
    const client = await connectGrpc({ port: server.ports[0]! });
    onTestFinished(() => client.close());
    async function* input() {
      yield* lines(1);
      await applied.promise;
      yield second;
    }
    await expect(
      client.clientStream(countStock, input(), { ...options, timeoutMs: 1000 }),
    ).rejects.toMatchObject({ status, indeterminate: true });
    expect(effects).toEqual([{ sku: "A", quantity: 1 }]);
  },
);

it.each([0, 2])("rejects a handler returning %i totals", async (count) => {
  class Bad extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      for await (const _ of call.input) {
        /* consume through half-close */
      }
      for (let i = 0; i < count; i++) await call.send({ total: 1n });
    }
  }
  const route = clientStream(
    countStock,
    streamOperation<CountLine, CountSummary>({
      name: "count",
      parse: countStock.input.parse,
      access: "public",
      handler: Bad,
    }),
  );
  const server = fixture({ extraRoutes: [route] });
  await send(
    await server.open(),
    13,
    { ":path": countStock.path },
    frame(request),
  );
});

it.each([
  ["missing", Buffer.alloc(0), "0", 13],
  ["duplicate", Buffer.alloc(10), "0", 13],
  ["overflow", frame(Uint8Array.from([8, ...Array(9).fill(128), 2])), "0", 13],
  ["wrong wire type", frame(Uint8Array.from([10, 0])), "0", 13],
  ["permission denied after data", frame(Uint8Array.from([8, 1])), "7", 7],
] as const)(
  "rejects a %s remote count",
  async (_name, bytes, status, expected) => {
    const server = createServer((req, res) => {
      req.resume();
      req.once("end", () => {
        res.writeHead(200, { "content-type": "application/grpc" });
        res.addTrailers({ "grpc-status": status });
        res.end(bytes);
      });
    });
    server.listen(0, hostname);
    await once(server, "listening");
    const client = await connectGrpc({
      port: (server.address() as AddressInfo).port,
    });
    onTestFinished(async () => {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    await expect(
      client.clientStream(countStock, lines(1)),
    ).rejects.toMatchObject({ status: expected });
  },
);

it("keeps unsigned 64-bit totals exact and rejects overflow before addition", () => {
  const max = 0xffff_ffff_ffff_ffffn;
  expect(addQuantity(max - 1n, 1)).toBe(max);
  expect(() => addQuantity(max, 1)).toThrow();
  expect(
    countStock.output.decode(countStock.output.encode({ total: max })),
  ).toEqual({ total: max });
  for (const total of [-1n, max + 1n, 1])
    expect(() => countStock.output.encode({ total } as never)).toThrow();
});

it("validates every envelope before decoding and stops an oversized announcement without waiting for its body", async () => {
  const seen: CountLine[] = [];
  class Count extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      for await (const line of call.input) seen.push(line);
      await call.send({ total: 2n });
    }
  }
  const route = clientStream(
    countStock,
    streamOperation<CountLine, CountSummary>({
      name: "count",
      parse: countStock.input.parse,
      access: "public",
      handler: Count,
    }),
  );
  const server = fixture({
    extraRoutes: [route],
    maxQueuedBytes: 10,
    maxQueuedMessages: 1,
  });
  const session = await server.open();
  const headers = { ":path": countStock.path };
  const joined = Buffer.concat([frame(request), frame(request)]);
  const legal = rpc(session, headers);
  legal.stream.write(joined.subarray(0, 3), () =>
    legal.stream.end(joined.subarray(3)),
  );
  expect(await legal.result(0)).toEqual(frame(Buffer.from([8, 2])));
  expect(seen).toHaveLength(2);
  const excessive = rpc(session, headers);
  excessive.stream.write(
    Buffer.concat([frame(request), Buffer.from([0, 0, 0, 0, 6])]),
  );
  await excessive.result(8);
  expect(seen).toHaveLength(3);
  await send(
    session,
    3,
    headers,
    Buffer.concat([frame(request), frame(Buffer.from([10, 1, 65, 16, 0]))]),
  );
  expect(seen).toHaveLength(4);
  await send(session, 3, headers, joined.subarray(0, joined.length - 1));
  expect(seen).toHaveLength(5);
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
});

it("closes a waiting producer when the peer sends a premature total", async () => {
  const started = Promise.withResolvers<void>();
  const returned = Promise.withResolvers<void>();
  const blocked = Promise.withResolvers<IteratorResult<CountLine>>();
  const input: AsyncIterable<CountLine> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          started.resolve();
          return blocked.promise;
        },
        async return() {
          blocked.resolve({ done: true, value: undefined });
          returned.resolve();
          return { done: true, value: undefined };
        },
      };
    },
  };
  const server = createServer(async (req, res) => {
    await started.promise;
    res.writeHead(200, { "content-type": "application/grpc" });
    res.write(frame(Buffer.alloc(0)));
    req.resume();
    req.once("end", () => {
      if (res.destroyed) return;
      res.addTrailers({ "grpc-status": "0" });
      res.end();
    });
  });
  server.listen(0, hostname);
  await once(server, "listening");
  const client = await connectGrpc({
    port: (server.address() as AddressInfo).port,
  });
  onTestFinished(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await expect(
    client.clientStream(countStock, input, { timeoutMs: 1000 }),
  ).rejects.toMatchObject({ status: 13 });
  await returned.promise;
});

it("rejects a handler that emits a total while the input is still open", async () => {
  class Early extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      for await (const line of call.input) {
        await call.send({ total: BigInt(line.quantity) });
        break;
      }
    }
  }
  const route = clientStream(
    countStock,
    streamOperation<CountLine, CountSummary>({
      name: "early",
      parse: countStock.input.parse,
      access: "public",
      handler: Early,
    }),
  );
  const server = fixture({ extraRoutes: [route] });
  const call = rpc(await server.open(), { ":path": countStock.path });
  call.stream.write(frame(request));
  await call.result(13);
});

it("does not mistake local iterator closure for the peer's half-close", async () => {
  class StopReading extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      const input = call.input[Symbol.asyncIterator]();
      const first = await input.next();
      const pending = input.next();
      await input.return!();
      await pending;
      await call.send({ total: BigInt(first.value.quantity) });
    }
  }
  const route = clientStream(
    countStock,
    streamOperation<CountLine, CountSummary>({
      name: "stopReading",
      parse: countStock.input.parse,
      access: "public",
      handler: StopReading,
    }),
  );
  const server = fixture({ extraRoutes: [route] });
  const call = rpc(await server.open(), { ":path": countStock.path });
  call.stream.write(frame(request));
  await call.result(13);
  expect(call.stream.writableEnded).toBe(false);
});

it("closes a producer that cancels its own call while opening the iterator", async () => {
  const client = await inventory();
  const controller = new AbortController();
  const returned = Promise.withResolvers<void>();
  const input: AsyncIterable<CountLine> = {
    [Symbol.asyncIterator]() {
      controller.abort();
      return {
        async next() {
          throw new Error("Cannot pull after cancellation");
        },
        async return() {
          returned.resolve();
          return { done: true, value: undefined };
        },
      };
    },
  };
  await expect(
    client.countStock(input, { ...options, signal: controller.signal }),
  ).rejects.toMatchObject({ status: 1 });
  await returned.promise;
});
