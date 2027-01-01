import {
  openUdp,
  type Datagram,
  type UdpClientOptions,
} from "stele-udp/client";
import { afterEach, expect, test, vi } from "vitest";

const metric: Datagram<number> = {
  name: "metric",
  parseInput(raw) {
    if (typeof raw !== "number") throw new Error("secret");
    return raw + 1;
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

test.each(["127.0.0.1", "::1"])(
  "keeps packet boundaries on %s",
  async (hostname) => {
    const packets: { body: unknown; port: number; address: string }[] = [];
    const received = Promise.withResolvers<void>();
    const server = await Bun.udpSocket({
      hostname,
      port: 0,
      socket: {
        data(_socket, data, port, address) {
          try {
            packets.push({ body: JSON.parse(data.toString()), port, address });
            if (packets.length === 2) received.resolve();
          } catch (error) {
            received.reject(error);
          }
        },
      },
    });
    const safety = setTimeout(
      () => received.reject(new Error("Missing packet")),
      2000,
    );
    try {
      const options = {
        port: server.port,
        ...(hostname === "::1" && { hostname }),
      };
      const opening = vi.spyOn(Bun, "udpSocket");
      const client = await openUdp(options);
      try {
        const socket = await opening.mock.results[0]?.value;
        expect(socket.address.address).toBe(hostname);
        expect(socket.remoteAddress).toMatchObject({
          address: hostname,
          port: server.port,
        });
        options.port = 1;
        const controller = new AbortController();
        const sent = client.send(metric, 1, {
          signal: controller.signal,
          proof: "ok",
        });
        controller.abort();
        await sent;
        await client.send(metric, 2);
        await received.promise;
        expect(packets.map((p) => p.body)).toEqual(
          expect.arrayContaining([
            {
              v: 1,
              type: "datagram",
              operation: "metric",
              input: 2,
              proof: "ok",
            },
            { v: 1, type: "datagram", operation: "metric", input: 3 },
          ]),
        );
        expect(packets).toHaveLength(2);
        expect(
          packets.every(
            (p) => p.address === hostname && p.port === packets[0]?.port,
          ),
        ).toBe(true);
      } finally {
        await client.close();
      }
      await client.close();
      await expect(client.send(metric, 3)).rejects.toMatchObject({
        code: "unavailable",
      });
    } finally {
      clearTimeout(safety);
      server.close();
    }
  },
);

function intercept(send: () => boolean) {
  let handlers: Bun.udp.ConnectedSocketHandler<"buffer"> | undefined;
  const socket = {
    send,
    close: vi.fn(),
    closed: false,
  } as unknown as Bun.udp.ConnectedSocket<"buffer">;
  const open = vi
    .spyOn(Bun, "udpSocket")
    .mockImplementation(async (options) => {
      handlers = options.socket;
      return socket;
    });
  return { open, socket, drain: () => handlers?.drain?.(socket) };
}

test("refuses local pressure without retry", async () => {
  let attempts = 0;
  const { drain } = intercept(() => {
    attempts++;
    return false;
  });
  const client = await openUdp({ port: 1234 });
  await expect(client.send(metric, 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  await drain();
  expect(attempts).toBe(1);
  await client.close();
});

test("rejects invalid limits, ports and non-loopback destinations before binding", async () => {
  const { open } = intercept(() => true);
  for (const options of [
    ...[0, -1, 1.5, 65_536, NaN].map((port) => ({ port })),
    ...[0, -1, 1.2, 65_508, Infinity, null].map((maxDatagramBytes) => ({
      port: 42,
      maxDatagramBytes,
    })),
    ...[
      "localhost",
      "127.1",
      "127.0.0.1.example",
      "0.0.0.0",
      "192.0.2.1",
      "::",
      "::ffff:127.0.0.1",
      null,
    ].map((hostname) => ({ port: 42, hostname })),
    null,
  ])
    await expect(openUdp(options as UdpClientOptions)).rejects.toMatchObject({
      code: "invalid",
    });
  expect(open).not.toHaveBeenCalled();
});

test("rejects invalid input, asynchronous parsers and cancellation before sending", async () => {
  let attempts = 0;
  intercept(() => {
    attempts++;
    return true;
  });
  const client = await openUdp({ port: 1234, maxDatagramBytes: 80 });
  const bad = {
    name: "m",
    parseInput: async () => {
      throw new Error("secret");
    },
  } as unknown as Datagram<number>;
  for (const result of [
    client.send(metric, "x" as unknown as number),
    client.send(bad, 1),
    client.send(metric, 1, { proof: "a".repeat(50) }),
    client.send(metric, 1, { signal: {} as AbortSignal }),
    client.send(metric, 1, { proof: 1 as unknown as string }),
    client.send(metric, 1, { commandId: "x" } as never),
    client.send(metric, 1, null as never),
  ])
    await expect(result).rejects.toMatchObject({
      code: "invalid",
      message: "UDP invalid",
    });
  const controller = new AbortController();
  const aborting = {
    ...metric,
    parseInput: () => {
      controller.abort();
      return 1;
    },
  };
  await expect(
    client.send(aborting, 1, { signal: controller.signal }),
  ).rejects.toMatchObject({ code: "cancelled" });
  await expect(
    client.send(metric, 1, { signal: controller.signal }),
  ).rejects.toMatchObject({ code: "cancelled" });
  const closing = {
    ...metric,
    parseInput: () => {
      void client.close();
      return 1;
    },
  };
  await expect(client.send(closing, 1)).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(attempts).toBe(0);
});

test("isolates socket failures and closes once", async () => {
  const { open, socket } = intercept(() => {
    throw new Error("secret");
  });
  open.mockRejectedValueOnce(new Error("secret"));
  await expect(openUdp({ port: 42 })).rejects.toMatchObject({
    code: "unavailable",
    message: "UDP unavailable",
  });
  const client = await openUdp({ port: 42 });
  await expect(client.send(metric, 1)).rejects.toMatchObject({
    code: "unavailable",
    message: "UDP unavailable",
  });
  await Promise.all([client.close(), client.close()]);
  expect(socket.close).toHaveBeenCalledTimes(1);
});

test("keeps malformed options and throwing accessors out of sends and public errors", async () => {
  let attempts = 0;
  intercept(() => {
    attempts++;
    return true;
  });
  const client = await openUdp({ port: 1234 });
  try {
    for (const options of [
      new Date(),
      { signal: Object.create(AbortSignal.prototype) },
      {
        get signal() {
          throw new Error("secret");
        },
      },
      {
        get proof() {
          throw new Error("secret");
        },
      },
    ]) {
      await expect(
        client.send(metric, 1, options as never),
      ).rejects.toMatchObject({ code: "invalid", message: "UDP invalid" });
    }
    expect(attempts).toBe(0);
  } finally {
    await client.close();
  }
});

test("retries socket release after close fails without reopening sends", async () => {
  const opening = vi.spyOn(Bun, "udpSocket");
  const client = await openUdp({ port: 42 });
  const socket = await opening.mock.results[0]!.value;
  const close = vi.spyOn(socket, "close").mockImplementationOnce(() => {
    throw new Error("failed to release");
  });
  try {
    await expect(client.close()).rejects.toMatchObject({ code: "unavailable" });
    expect(socket.closed).toBe(false);
    await expect(client.send(metric, 1)).rejects.toMatchObject({
      code: "unavailable",
    });
    await client.close();
    expect(socket.closed).toBe(true);
    await client.close();
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    close.mockRestore();
    if (!socket.closed) socket.close();
  }
});

test("surfaces early socket closure and sanitizes close failures", async () => {
  const { socket } = intercept(() => true);
  const client = await openUdp({ port: 42 });
  vi.mocked(socket.close).mockImplementationOnce(() => {
    throw new Error("secret");
  });
  await expect(client.close()).rejects.toMatchObject({
    code: "unavailable",
    message: "UDP unavailable",
  });
  await expect(client.send(metric, 1)).rejects.toMatchObject({
    code: "unavailable",
  });
  Object.assign(socket, { closed: true });
  await expect(openUdp({ port: 42 })).rejects.toMatchObject({
    code: "unavailable",
  });
});
