import { once } from "node:events";
import {
  createServer,
  type Http2Server,
  type Http2ServerResponse,
} from "node:http2";
import { createServer as tcp, type Server, type Socket } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { connectGrpc, type GrpcClientOptions } from "stele-grpc/client";
import { reserve } from "../examples/inventory";
import { certificates } from "../../stele-tcp/tests/certificates";
import { fixture, frame, hostname, success, grant } from "./fixture";

const unit = { sku: "A", quantity: 1 };

async function open(port: number, options: Partial<GrpcClientOptions> = {}) {
  const client = await connectGrpc({ port, ...options });
  onTestFinished(() => client.close());
  return client;
}

async function listen(server: Server | Http2Server) {
  server.listen(0, hostname);
  await once(server, "listening");
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return address.port;
}

function peer(reply: (res: Http2ServerResponse) => void) {
  return listen(
    createServer((req, res) => {
      req.resume();
      req.once("end", () => reply(res));
    }),
  );
}

it("does not replay a committed reservation", async () => {
  let effects = 0;
  const port = await peer((res) => {
    effects++;
    res.stream.session!.destroy();
  });
  const client = await open(port);
  await expect(
    client.unary(reserve, unit, { commandId: "commit" }),
  ).rejects.toMatchObject({ status: 14, indeterminate: true });
  await client.close();
  expect(effects).toBe(1);
});

it("uses the final status after a valid response without disclosing remote errors", async () => {
  const client = await open(
    await peer((res) => {
      res.writeHead(200, { "content-type": "application/grpc" });
      res.addTrailers({ "grpc-status": "7", "grpc-message": "private-detail" });
      res.end(frame(reserve.output.encode(success)));
    }),
  );
  const call = client.unary(reserve, unit);
  await expect(call).rejects.toMatchObject({ status: 7, indeterminate: true });
  await expect(call).rejects.not.toThrow("private-detail");
});

it.each([
  ["missing status", undefined, frame(Buffer.alloc(0)), 14],
  ["noncanonical status", "00", frame(Buffer.alloc(0)), 13],
  ["invalid status", "17", frame(Buffer.alloc(0)), 13],
  ["missing frame", "0", Buffer.alloc(0), 13],
  ["malformed receipt", "0", frame(Buffer.from([8, 1])), 13],
  ["lossy boolean", "0", frame(Buffer.from([8, 2, 18, 1, 65])), 13],
  ["duplicate message", "0", Buffer.alloc(10), 13],
  ["compressed response", "0", Buffer.from([1, 0, 0, 0, 0]), 13],
  ["oversize declaration", "0", Buffer.from([0, 0, 1, 0, 1]), 8],
] as const)(
  "rejects %s before accepting a receipt",
  async (_name, status, bytes, expected) => {
    const client = await open(
      await peer((res) => {
        res.writeHead(200, { "content-type": "application/grpc" });
        if (status) res.addTrailers({ "grpc-status": status });
        res.end(bytes);
      }),
    );
    await expect(client.unary(reserve, unit)).rejects.toMatchObject({
      status: expected,
      indeterminate: true,
    });
  },
);

it.each([
  ["a premature status", { "grpc-status": "7" }, 13],
  ["an oversized field", { "x-hint": "x".repeat(513) }, 8],
  [
    "a premature status and an oversized field",
    { "x-hint": "x".repeat(513), "grpc-status": "7" },
    8,
  ],
] as const)(
  "rejects an informational block containing %s",
  async (_name, fields, status) => {
    let calls = 0;
    const client = await open(
      await peer((res) => {
        res.stream.additionalHeaders({ ":status": 103, "x-hint": "allowed" });
        if (++calls === 1)
          res.stream.additionalHeaders({ ":status": 103, ...fields });
        res.writeHead(200, { "content-type": "application/grpc" });
        res.addTrailers({ "grpc-status": "0" });
        res.end(frame(reserve.output.encode(success)));
      }),
      { maxMetadataBytes: 512 },
    );
    await expect(client.unary(reserve, unit)).rejects.toMatchObject({
      status,
      indeterminate: true,
    });
    await expect(client.unary(reserve, unit)).resolves.toEqual(success);
  },
);

it("limits both response header blocks and rejects an oversized frame before decoding", async () => {
  for (const block of ["header", "trailer", "frame"]) {
    const client = await open(
      await peer((res) => {
        const large = { "x-large": "x".repeat(513) };
        res.writeHead(200, {
          "content-type": "application/grpc",
          ...(block === "header" && large),
        });
        res.addTrailers({
          "grpc-status": "0",
          ...(block === "trailer" && large),
        });
        res.end(frame(Buffer.alloc(block === "frame" ? 65 : 0)));
      }),
      { maxMetadataBytes: 512, maxMessageBytes: 64 },
    );
    let decoded = 0;
    const method = {
      ...reserve,
      output: {
        ...reserve.output,
        decode() {
          decoded++;
          return success;
        },
      },
    };
    await expect(client.unary(method, unit)).rejects.toMatchObject({
      status: 8,
      indeterminate: true,
    });
    expect(decoded).toBe(0);
  }
});

it("validates the target, transport and limits before opening", async () => {
  for (const bad of [
    { port: 0 },
    { port: 65536 },
    { hostname: "localhost" },
    { hostname: "127.0.0.1@invalid" },
    { hostname: "::" },
    { tls: { rejectUnauthorized: false } },
    { maxInFlight: 0 },
    { timeoutMs: 2 ** 31 },
    { maxMessageBytes: -1 },
    { maxMetadataBytes: NaN },
  ])
    await expect(
      connectGrpc({ port: 42, ...bad } as GrpcClientOptions),
    ).rejects.toThrow();
});

it("never reaches the verifier for preflight failures", async () => {
  let authenticated = 0;
  const server = fixture({
    authenticate: async () => {
      authenticated++;
      return grant();
    },
  });
  await server.app.listen();
  const client = await open(server.ports[0]!, {
    maxMessageBytes: 5,
    maxMetadataBytes: 512,
  });
  const credential = "auth";
  for (const [input, options, status] of [
    [{ ...unit, quantity: 0 }, { credential }, 3],
    [{ ...unit, sku: "AB" }, { credential }, 8],
    [unit, { credential: "x".repeat(513) }, 8],
    [unit, { credential: "a,b" }, 3],
    [unit, { credential, commandId: "x\ny" }, 3],
    [unit, { credential, signal: AbortSignal.abort() }, 1],
    [unit, { credential, timeoutMs: 0 }, 4],
  ] as const)
    await expect(client.unary(reserve, input, options)).rejects.toMatchObject({
      status,
      indeterminate: false,
    });
  expect(authenticated).toBe(0);
  expect(server.calls).toHaveLength(0);
});

it("shares one authenticated connection without carrying identity between calls", async () => {
  const { cert, key, ca } = certificates();
  const users: string[] = [];
  const server = fixture({
    tls: { cert, key },
    authenticate: async (token) => {
      users.push(token);
      return grant(token);
    },
  });
  await server.app.listen();
  const port = server.ports[0]!;
  for (const tls of [
    { ca, serverName: "invalid.example" },
    { ca },
    { ca: certificates().ca, serverName: "localhost" },
  ]) {
    const client = await open(port, { tls });
    await expect(
      client.unary(reserve, unit, { credential: "secret" }),
    ).rejects.toMatchObject({ status: 14, indeterminate: false });
  }
  expect(users).toEqual([]);
  const client = await open(port, { tls: { ca, serverName: "localhost" } });
  await Promise.all(
    ["a", "b"].map((credential) =>
      client.unary(reserve, unit, {
        credential,
        commandId: credential,
        correlationId: credential,
      }),
    ),
  );
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 16,
  });
  expect(users.sort()).toEqual(["a", "b"]);
  for (const ctx of server.calls) {
    expect(ctx.commandId).toBe(ctx.principal!.subject);
    expect(ctx.correlationId).toBe(ctx.principal!.subject);
  }
  server.metric("active_sessions", 1);
});

it("bounds handshakes and cancels while establishing TLS", async () => {
  for (const cancel of [true, false]) {
    const connected = Promise.withResolvers<Socket>();
    const port = await listen(
      tcp((socket) => {
        socket.resume();
        connected.resolve(socket);
      }),
    );
    const client = await open(port, { tls: { serverName: "localhost" } });
    const control = new AbortController();
    const pending = client.unary(reserve, unit, {
      credential: "secret",
      signal: control.signal,
      timeoutMs: cancel ? 2000 : 150,
    });
    const socket = await connected.promise;
    const closed = once(socket, "close");
    if (cancel) control.abort();
    await expect(pending).rejects.toMatchObject({
      status: cancel ? 1 : 4,
      indeterminate: false,
    });
    await closed;
  }
});

it("closes a TLS socket when the session manager times out first", async () => {
  const sockets: Socket[] = [];
  const connected = Promise.withResolvers<void>();
  let closed = 0;
  const port = await listen(
    tcp((socket) => {
      sockets.push(socket);
      socket.on("close", () => closed++);
      socket.resume();
      connected.resolve();
    }),
  );
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
  });
  const client = await open(port, {
    timeoutMs: 25_000,
    tls: { serverName: "localhost" },
  });
  // Use real TCP and TLS, advancing only the 20 s connection timer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const failed = expect(client.unary(reserve, unit)).rejects.toMatchObject({
      status: 14,
      indeterminate: false,
    });
    await connected.promise;
    await vi.advanceTimersByTimeAsync(20_000);
    await failed;
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(() => expect(closed).toBe(1));
  await expect(
    client.unary(reserve, unit, { timeoutMs: 150 }),
  ).rejects.toMatchObject({ status: 4, indeterminate: false });
  await client.close();
  expect(sockets).toHaveLength(2);
  await vi.waitFor(() => expect(closed).toBe(2));
});

it("rejects saturation immediately and propagates remote expiry", async () => {
  const started = Promise.withResolvers<void>();
  const server = fixture({ timeoutMs: 150 }, async (_input, ctx) => {
    started.resolve();
    if (!ctx.signal.aborted) await once(ctx.signal, "abort");
    return success;
  });
  await server.app.listen();
  const client = await open(server.ports[0]!, { maxInFlight: 1 });
  const first = client.unary(reserve, unit);
  await started.promise;
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 8,
    indeterminate: false,
  });
  await expect(first).rejects.toMatchObject({ status: 4, indeterminate: true });
  expect(server.calls).toHaveLength(1);
});

it("cancels just one active RPC and closes the shared channel idempotently", async () => {
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const server = fixture({}, async (input, ctx) => {
    if (input.quantity === 1) {
      started.resolve();
      if (!ctx.signal.aborted) await once(ctx.signal, "abort");
      cancelled.resolve();
    }
    return success;
  });
  await server.app.listen();
  const client = await open(server.ports[0]!);
  const control = new AbortController();
  const pending = client.unary(reserve, unit, { signal: control.signal });
  await started.promise;
  control.abort();
  await expect(pending).rejects.toMatchObject({
    status: 1,
    indeterminate: true,
  });
  await cancelled.promise;
  await expect(
    client.unary(reserve, { ...unit, quantity: 2 }),
  ).resolves.toEqual(success);
  expect(client.close()).toBe(client.close());
  await client.close();
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 14,
    indeterminate: false,
  });
});

it("keeps a committed effect indeterminate when the response exceeds the server limit", async () => {
  let effects = 0;
  const server = fixture({ maxMessageBytes: 5 }, async () => {
    effects++;
    return { confirmed: true, reservationId: "oversized" };
  });
  await server.app.listen();
  const client = await open(server.ports[0]!);
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 8,
    indeterminate: true,
  });
  expect(effects).toBe(1);
});

it("keeps a committed effect indeterminate if the grant expires before confirmation", async () => {
  let effects = 0;
  const server = fixture(
    { authenticate: async () => grant("alice", Date.now() + 150) },
    async (_input, ctx) => {
      effects++;
      if (!ctx.signal.aborted) await once(ctx.signal, "abort");
      return success;
    },
  );
  await server.app.listen();
  const client = await open(server.ports[0]!);
  await expect(
    client.unary(reserve, unit, { credential: "a" }),
  ).rejects.toMatchObject({ status: 16, indeterminate: true });
  expect(effects).toBe(1);
});

it("closes one shared handshake without submitting cancelled credentials", async () => {
  const connected = Promise.withResolvers<Socket>();
  let sockets = 0;
  const port = await listen(
    tcp((socket) => {
      sockets++;
      socket.resume();
      connected.resolve(socket);
    }),
  );
  const client = await open(port, {
    tls: { serverName: "localhost" },
    maxInFlight: 2,
  });
  const control = new AbortController();
  const first = client.unary(reserve, unit, { signal: control.signal });
  const second = client.unary(reserve, unit, { credential: "neighbor" });
  const socket = await connected.promise;
  const closed = once(socket, "close");
  control.abort();
  await expect(first).rejects.toMatchObject({
    status: 1,
    indeterminate: false,
  });
  expect(socket.destroyed).toBe(false);
  const stopped = expect(second).rejects.toMatchObject({
    status: 14,
    indeterminate: false,
  });
  await Promise.all([client.close(), stopped, closed]);
  expect(sockets).toBe(1);
});

it("rejects forged caller metadata and malformed signals before reserving capacity", async () => {
  const server = fixture();
  await server.app.listen();
  const client = await open(server.ports[0]!, { maxInFlight: 1 });
  for (const options of [
    { principal: { subject: "alice", tenant: "north" } },
    { signal: {} },
    { credential: ["a", "b"] },
  ]) {
    await expect(
      client.unary(reserve, unit, options as never),
    ).rejects.toMatchObject({ status: 3, indeterminate: false });
  }
  expect(server.calls).toHaveLength(0);
  await expect(client.unary(reserve, unit)).resolves.toEqual(success);
});

it("honors a trailers-only refusal on HTTP 200", async () => {
  const client = await open(
    await peer((res) => {
      res.stream.respond(
        {
          ":status": 200,
          "content-type": "application/grpc",
          "grpc-status": "7",
        },
        { endStream: true },
      );
    }),
  );
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 7,
    indeterminate: false,
  });
});

it("rejects a second terminal status", async () => {
  const client = await open(
    await peer((res) => {
      res.writeHead(200, {
        "content-type": "application/grpc",
        "grpc-status": "0",
      });
      res.addTrailers({ "grpc-status": "0" });
      res.end(frame(reserve.output.encode(success)));
    }),
  );
  await expect(client.unary(reserve, unit)).rejects.toMatchObject({
    status: 13,
    indeterminate: true,
  });
});
