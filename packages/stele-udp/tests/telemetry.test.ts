import { createSocket } from "node:dgram";
import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { telemetryDemo, type Sample } from "../examples/telemetry";

const hostname = "127.0.0.1";
const sample = { sensor: "oven", sequence: 3, value: 21.5 };
function packet(input: unknown) {
  return Buffer.from(
    JSON.stringify({ v: 1, type: "datagram", operation: "sample", input }),
  );
}

it("preserves duplicates without inventing order", async () => {
  const received: number[] = [];
  const app = telemetryDemo(
    () => {},
    (reading) => received.push(reading.sequence),
  );
  onTestFinished(() => app.stop());
  // Exercise the real receive path without relying on network delivery or order.
  const observed = vi.spyOn(Bun, "udpSocket");
  try {
    await app.listen();
    const options = observed.mock
      .calls[0]![0] as unknown as Bun.udp.SocketOptions<"buffer">;
    const socket = (await observed.mock.results[0]!
      .value) as Bun.udp.Socket<"buffer">;
    const inject = (input: unknown) =>
      options.socket!.data!(socket, packet(input), 42, hostname, {
        truncated: false,
        ipv6: false,
      });
    for (const sequence of [3, 1, 3]) inject({ ...sample, sequence });
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received.toSorted()).toEqual([1, 3, 3]);
    inject({ ...sample, sequence: 5 });
    await vi.waitFor(() => expect(received).toContain(5));
    for (const invalid of [
      null,
      { ...sample, sensor: "" },
      { ...sample, value: "21.5" },
      { ...sample, sequence: 0.5 },
      { ...sample, principal: "spoofed" },
    ])
      inject(invalid);
    await vi.waitFor(() =>
      expect(app.metrics).toContain(
        'stele_operation_duration_seconds_count{transport="telemetry",outcome="invalid"} 5\n',
      ),
    );
    expect(received).toHaveLength(4);
  } finally {
    observed.mockRestore();
  }
});

it("keeps async recording and its failure in the operation during shutdown", async () => {
  let port = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const app = telemetryDemo(
    (bound) => (port = bound),
    async () => {
      entered.resolve();
      await release.promise;
    },
  );
  onTestFinished(() => app.stop());
  await app.listen();
  const peer = await Bun.udpSocket({ hostname, port: 0 });
  onTestFinished(() => peer.close());
  try {
    expect(peer.send(packet(sample), port, hostname)).toBe(true);
    await entered.promise;
    const stopping = app.stop();
    await setImmediate();
    expect(app.hasPendingWork()).toBe(true);
    release.reject(new Error("recording failed"));
    await stopping;
    expect(app.metrics).toContain(
      'stele_operation_duration_seconds_count{transport="telemetry",outcome="internal"} 1\n',
    );
    expect(app.hasPendingWork()).toBe(false);
  } finally {
    release.resolve();
  }
});

it("receives an independent node:dgram measurement on loopback", async () => {
  const observed = Promise.withResolvers<Sample>();
  let port = 0;
  const app = telemetryDemo((bound) => (port = bound), observed.resolve);
  onTestFinished(() => app.stop());
  await app.listen();
  expect(app.port).toBeUndefined();
  expect(port).toBeGreaterThan(0);
  const peer = createSocket("udp4");
  onTestFinished(() => {
    peer.close();
  });
  const timer = setTimeout(
    () => observed.reject(new Error("No measurement received")),
    2_000,
  );
  try {
    peer.on("error", observed.reject);
    peer.bind(0, hostname, () => peer.send(packet(sample), port, hostname));
    await expect(observed.promise).resolves.toEqual(sample);
  } finally {
    clearTimeout(timer);
  }
});
