import type { Principal, SessionMetrics, TransportHost } from "stele-core";
import { udp, type UdpOptions } from "stele-udp";
import { expect, it, onTestFinished, vi } from "vitest";

const hostname = "127.0.0.1";
const identity = { tenant: "north", subject: "alice" };
const packet = (input: string, proof = "ok") =>
  Buffer.from(
    JSON.stringify({
      v: 1,
      type: "datagram",
      operation: "metric",
      input,
      proof,
    }),
  );

function fixture(
  options: Partial<UdpOptions> = {},
  overrides: Partial<TransportHost> = {},
) {
  const metrics: SessionMetrics = {
    activeSessions: 0,
    queuedMessages: 0,
    queuedBytes: 0,
    slowClosures: 0,
    rejected: 0,
    errors: 0,
  };
  const calls: unknown[] = [];
  const instance = udp({
    name: "test",
    port: 0,
    operations: [],
    authenticate: "public",
    maxInFlight: 1,
    ...options,
  }).create({
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    sessionMetrics: metrics,
    accepting: () => true,
    async dispatch(_name, input) {
      calls.push(input);
    },
    fatal(error) {
      throw error;
    },
    ...overrides,
  });
  onTestFinished(() => instance.close());
  // Observe the real listener to inject kernel flags and asynchronous errors
  // that cannot reliably be induced on loopback.
  async function open(withdrawWhileOpening = false) {
    const observed = vi.spyOn(Bun, "udpSocket");
    try {
      const opening = instance.open();
      if (withdrawWhileOpening) {
        instance.withdraw();
        expect(instance.hasPendingWork()).toBe(true);
      }
      await opening;
      const options = observed.mock
        .calls[0]![0] as unknown as Bun.udp.SocketOptions<"buffer">;
      const socket = (await observed.mock.results[0]!
        .value) as Bun.udp.Socket<"buffer">;
      const inject = (bytes: Buffer, truncated = false) =>
        options.socket!.data!(socket, bytes, 42, hostname, {
          truncated,
          ipv6: false,
        });
      const error = () =>
        options.socket!.error!(socket, new Error("packet error"));
      return { socket, inject, error };
    } finally {
      observed.mockRestore();
    }
  }
  return { instance, metrics, calls, open };
}

it("drops incomplete and saturated packets", async () => {
  let pending = 0;
  let maxPending = 0;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const proofs: string[] = [];
  const { open, metrics, calls } = fixture({
    maxDatagramBytes: 100,
    async authenticate(proof) {
      proofs.push(proof);
      maxPending = Math.max(maxPending, ++pending);
      if (proof === "hold") {
        entered.resolve();
        await resume.promise;
      }
      pending--;
      return identity;
    },
  });
  const { socket, inject } = await open();
  const sender = await Bun.udpSocket({ hostname, port: 0 });
  onTestFinished(() => sender.close());
  const send = (bytes: Buffer) =>
    expect(sender.send(bytes, socket.port, hostname)).toBe(true);
  try {
    inject(packet("valid prefix"), true);
    const bad = packet("?");
    bad[bad.indexOf("?")] = 0xff;
    send(bad);
    send(packet("x".repeat(100)));
    await vi.waitFor(() => expect(metrics.rejected).toBe(3));
    send(packet("first", "hold"));
    await entered.promise;
    send(packet("overload"));
    await vi.waitFor(() => expect(metrics.rejected).toBe(4));
    expect(metrics).toMatchObject({
      queuedBytes: 0,
      queuedMessages: 0,
      activeSessions: 0,
    });
    expect(maxPending).toBe(1);
    expect(calls).toEqual([]);
    resume.resolve();
    await vi.waitFor(() => expect(calls).toEqual(["first"]));
    send(packet("last"));
    await vi.waitFor(() => expect(calls).toEqual(["first", "last"]));
    expect(proofs).toEqual(["hold", "ok"]);
    expect(pending).toBe(0);
  } finally {
    resume.resolve();
  }
});

it("holds capacity until an expired verifier settles and rejects its late result", async () => {
  const expired = Promise.withResolvers<void>();
  const verification = Promise.withResolvers<Principal>();
  const { open, calls, metrics } = fixture({
    timeoutMs: 50,
    async authenticate(proof, signal) {
      if (proof === "ok") return identity;
      signal.addEventListener("abort", () => expired.resolve(), { once: true });
      return verification.promise;
    },
  });
  const { inject } = await open();
  try {
    inject(packet("late", "hold"));
    await expired.promise;
    inject(packet("overload"));
    expect(calls).toEqual([]);
    verification.resolve(identity);
    await vi.waitFor(() => expect(metrics.rejected).toBe(2));
    inject(packet("admitted"));
    await vi.waitFor(() => expect(calls).toEqual(["admitted"]));
  } finally {
    verification.resolve(identity);
  }
});

it("checks admission before decoding and after verifying an owned packet", async () => {
  let accepting = false;
  const verification = Promise.withResolvers<Principal>();
  const proofs: string[] = [];
  const { open, calls, metrics } = fixture(
    {
      async authenticate(proof) {
        proofs.push(proof);
        return verification.promise;
      },
    },
    { accepting: () => accepting },
  );
  const { inject } = await open();
  try {
    inject(packet("opening"));
    expect(metrics.rejected).toBe(1);
    accepting = true;
    inject(packet("early", "first"));
    await vi.waitFor(() => expect(proofs).toEqual(["first"]));
    accepting = false;
    verification.resolve(identity);
    await vi.waitFor(() => expect(metrics.rejected).toBe(2));
    accepting = true;
    const reusable = packet("copied");
    inject(reusable);
    reusable.fill(0);
    await vi.waitFor(() => expect(calls).toEqual(["copied"]));
  } finally {
    verification.resolve(identity);
  }
});

it("withdraws verification immediately and lets admitted operations drain", async () => {
  const pending = Promise.withResolvers<AbortSignal>();
  const granted = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const verification = Promise.withResolvers<Principal>();
  const inputs: unknown[] = [];
  const { instance, open } = fixture(
    {
      maxInFlight: 2,
      async authenticate(proof, signal) {
        if (proof === "ok") return identity;
        pending.resolve(signal);
        return verification.promise;
      },
    },
    {
      async dispatch(_name, input, meta) {
        inputs.push(input);
        granted.resolve(meta!.signal!);
        await release.promise;
      },
    },
  );
  const { inject, socket } = await open();
  try {
    inject(packet("granted"));
    const dispatchSignal = await granted.promise;
    inject(packet("pending", "hold"));
    const proofSignal = await pending.promise;
    instance.withdraw();
    expect(socket.closed).toBe(true);
    expect(proofSignal.aborted).toBe(true);
    expect(dispatchSignal.aborted).toBe(false);
    const closing = instance.close();
    release.resolve();
    await release.promise;
    expect(instance.hasPendingWork()).toBe(true);
    inject(packet("withdrawn"));
    verification.resolve(identity);
    await closing;
    expect(instance.hasPendingWork()).toBe(false);
    expect(inputs).toEqual(["granted"]);
  } finally {
    release.resolve();
    verification.resolve(identity);
  }
});

it("releases capacity after a dispatch error without counting it a second time", async () => {
  const attempts: unknown[] = [];
  const { open, metrics } = fixture(
    {},
    {
      async dispatch(name, input, meta) {
        attempts.push({
          name,
          input,
          principal: meta?.principal,
          deadline: meta?.deadlineMs,
        });
        if (input === "fail") throw new Error("operation failed");
      },
    },
  );
  const { inject, error } = await open();
  error();
  const before = Date.now();
  inject(packet("fail", "no authority"));
  await vi.waitFor(() => expect(attempts).toHaveLength(1));
  const after = Date.now();
  inject(packet("success"));
  await vi.waitFor(() => expect(attempts).toHaveLength(2));
  expect(attempts[0]).toMatchObject({
    name: "metric",
    input: "fail",
    principal: undefined,
    deadline: expect.any(Number),
  });
  const { deadline } = attempts[0] as { deadline: number };
  expect(deadline).toBeGreaterThanOrEqual(before + 5_000);
  expect(deadline).toBeLessThanOrEqual(after + 5_000);
  expect(metrics.errors).toBe(1);
  expect(metrics.rejected).toBe(0);
});

it("closes a late bind without announcing the port", async () => {
  const ports: number[] = [];
  const { instance, open } = fixture({ onBound: (port) => ports.push(port) });
  const { socket } = await open(true);
  expect(ports).toEqual([]);
  expect(socket.closed).toBe(true);
  expect(instance.hasPendingWork()).toBe(false);
});

it("refuses a listener lost while announcing the bound port", async () => {
  const announced = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { instance } = fixture({
    async onBound() {
      announced.resolve();
      await release.promise;
    },
  });
  const observed = vi.spyOn(Bun, "udpSocket");
  try {
    const opening = instance.open();
    await announced.promise;
    const socket = await observed.mock.results[0]!.value;
    socket.close();
    release.resolve();
    await expect(opening).rejects.toThrow("closed during startup");
    expect(instance.hasPendingWork()).toBe(false);
  } finally {
    release.resolve();
    observed.mockRestore();
  }
});

it("fails closed if a protected binding receives an invalid principal", async () => {
  const { open, metrics, calls } = fixture({
    async authenticate(proof) {
      if (proof === "missing") return undefined as unknown as Principal;
      if (proof === "inherited") return Object.create(identity);
      return identity;
    },
  });
  const { inject } = await open();
  inject(packet("first", "missing"));
  await vi.waitFor(() => expect(metrics.rejected).toBe(1));
  inject(packet("second", "inherited"));
  await vi.waitFor(() => expect(metrics.rejected).toBe(2));
  inject(packet("third"));
  await vi.waitFor(() => expect(calls).toEqual(["third"]));
});

it("checks the original deadline even before the expiry timer runs", async () => {
  const now = Date.now();
  const { open, metrics, calls } = fixture({
    async authenticate() {
      clock.mockReturnValue(now + 5_000);
      return identity;
    },
  });
  const { inject } = await open();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    inject(packet("expired"));
    await vi.waitFor(() => expect(metrics.rejected).toBe(1));
    expect(calls).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});
