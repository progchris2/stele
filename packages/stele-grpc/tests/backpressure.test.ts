import { once } from "node:events";
import { createServer, type Http2ServerResponse } from "node:http2";
import type { AddressInfo } from "node:net";
import { grpc } from "stele-grpc";
import { connectGrpc, type GrpcClientOptions } from "stele-grpc/client";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  defaults,
  grant,
  hostname,
  frame,
  level,
  rpc,
  send,
  streaming,
  watch,
} from "./fixture";

it.each(["reset", "withdrawal", "deadline", "expiry"])(
  "stops producing for a slow reader on %s",
  async (mode) => {
    let produced = 0;
    const closed = Promise.withResolvers<boolean>();
    const server = streaming(
      async (call, ctx) => {
        for await (const _ of call.input) {
          try {
            const large = { ...level, sku: "A".repeat(32_768) };
            while (produced < 1000) {
              produced++;
              await call.send(large);
            }
          } finally {
            closed.resolve(ctx.signal.aborted);
          }
        }
      },
      {
        streamTimeoutMs: mode === "deadline" ? 350 : 15_000,
        authenticate: async () =>
          grant("alice", Date.now() + (mode === "expiry" ? 350 : 30_000)),
      },
    );
    const client = await server.open();
    const blocked = rpc(client, { ":path": watch.path, authorization: "a" });
    blocked.stream.pause();
    blocked.stream.end(frame(watch.input.encode({ sku: "A" })));
    await vi.waitFor(() => {
      expect(produced).toBeGreaterThan(0);
      server.metric("queued_messages", 1);
    });
    const before = produced;
    await send(client, 0, { authorization: "a" });
    expect(produced).toBe(before);
    expect(produced).toBeLessThan(1000);
    if (mode === "reset") blocked.stream.close(8);
    if (mode === "withdrawal") await server.app.stop();
    expect(await closed.promise).toBe(true);
    await vi.waitFor(() => server.metric("queued_messages", 0));
    server.metric("queued_bytes", 0);
    if (mode !== "withdrawal") await server.app.stop();
    expect(server.app.hasPendingWork()).toBe(false);
  },
);

it.each(["maxQueuedMessages", "maxQueuedBytes", "streamTimeoutMs"] as const)(
  "validates %s on both peers before opening",
  async (name) => {
    for (const n of [0, -1, 1.5, NaN]) {
      expect(() => grpc({ ...defaults, [name]: n })).toThrow();
      await expect(connectGrpc({ port: 42, [name]: n })).rejects.toMatchObject({
        status: 3,
      });
    }
  },
);

async function remote(
  reply: (res: Http2ServerResponse) => void,
  options: Partial<GrpcClientOptions> = {},
) {
  const server = createServer((req, res) => {
    req.resume();
    req.once("end", () => {
      res.writeHead(200, { "content-type": "application/grpc" });
      res.addTrailers({ "grpc-status": "0" });
      reply(res);
    });
  });
  server.listen(0, hostname);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const client = await connectGrpc({ port, ...options });
  onTestFinished(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return client.serverStream(watch, { sku: "A" })[Symbol.asyncIterator]();
}

it.each(["messages", "bytes"] as const)(
  "bounds coalesced frames independently by %s",
  async (mode) => {
    const body = frame(watch.output.encode(level));
    const items = await remote(
      (res) => res.end(Buffer.concat([body, body, body])),
      {
        maxQueuedMessages: mode === "messages" ? 2 : 32,
        maxQueuedBytes: mode === "bytes" ? body.length * 2 : 256 * 1024,
      },
    );
    expect((await items.next()).value).toEqual(level);
    expect((await items.next()).value).toEqual(level);
    await expect(items.next()).rejects.toMatchObject({ status: 8 });
  },
);

it("checks a fragmented announcement before waiting for its payload", async () => {
  const items = await remote(
    (res) => {
      res.write(Buffer.from([0, 0]), () => res.write(Buffer.from([0, 1, 0])));
    },
    { maxQueuedBytes: 260 },
  );
  await expect(items.next()).rejects.toMatchObject({ status: 8 });
});

it("reads fragmented and joined envelopes without losing bytes", async () => {
  const body = frame(watch.output.encode(level));
  const items = await remote((res) => {
    res.write(body.subarray(0, 2), () =>
      res.write(body.subarray(2, 7), () =>
        res.end(Buffer.concat([body.subarray(7), body])),
      ),
    );
  });
  expect((await items.next()).value).toEqual(level);
  expect((await items.next()).value).toEqual(level);
  expect((await items.next()).done).toBe(true);
});

it("refuses an unslowable oversized output with RESOURCE_EXHAUSTED", async () => {
  const server = streaming(
    async (call) => {
      for await (const _ of call.input) await call.send(level);
    },
    { maxQueuedBytes: 9 },
  );
  await send(
    await server.open(),
    8,
    { ":path": watch.path },
    frame(watch.input.encode({ sku: "A" })),
  );
  await vi.waitFor(() => server.metric("queued_messages", 0));
  server.metric("queued_bytes", 0);
});

it("releases the producer after a Connect serialization limit", async () => {
  const stopped = Promise.withResolvers<void>();
  const server = streaming(
    async (call) => {
      for await (const _ of call.input) {
        try {
          await call.send(level);
        } finally {
          stopped.resolve();
        }
      }
    },
    { maxMessageBytes: 5 },
  );
  await send(
    await server.open(),
    8,
    { ":path": watch.path },
    frame(watch.input.encode({ sku: "A" })),
  );
  await stopped.promise;
  await server.app.stop();
  expect(server.app.hasPendingWork()).toBe(false);
});
