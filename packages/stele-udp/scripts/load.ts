import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
} from "stele-core";
import { udp } from "stele-udp";
import { openUdp, UdpError } from "stele-udp/client";
import { sample, type Sample } from "../examples/telemetry";
import { createProtocol } from "../src/protocol";

const attempted = 1_000;
const maxInFlight = 16;
const measurement = { sensor: "oven", value: 21.5 };
const sent = new Set<number>();
const accepted = new Set<number>();
const arrivals = new Set<number>();
const handled = new Set<number>();
const started: number[] = [];
const times: number[] = [];
const release = Promise.withResolvers<void>();
let port = 0;
let sends = 0;
let received = 0;
let unexpected = 0;
let localRefused = 0;
let active = 0;
let peak = 0;

class RecordSample extends OperationHandler<Sample, void> {
  async handle({ sequence }: Sample) {
    times.push(performance.now() - started[sequence]!);
    peak = Math.max(peak, ++active);
    try {
      // Hold one operation across withdrawal. Other handlers yield under load.
      if (times.length === 1) await release.promise;
      else await setImmediate();
      handled.add(sequence);
    } finally {
      active--;
    }
  }
}

class App extends Application {}
const app = new App({
  config: new ConfigService({ METRICS_PORT: "0" }),
  logger: new InMemoryLoggerAdapter("error"),
  httpListen: false,
  transports: [
    udp({
      name: "load",
      port: 0,
      onBound: (bound) => (port = bound),
      authenticate: "public",
      maxInFlight,
      operations: [
        operation({
          name: sample.name,
          parse: sample.parseInput,
          handler: RecordSample,
          access: "public",
        }),
      ],
    }),
  ],
});

// Observe real socket sends and arrivals before admission, including duplicates
// that may later be refused. Instrument only the sockets opened by this script.
async function open() {
  const bind = Bun.udpSocket;
  type Options =
    Bun.udp.SocketOptions<"buffer"> | Bun.udp.ConnectSocketOptions<"buffer">;
  const protocol = createProtocol();
  let source: { address: string; port: number } | undefined;
  function sequence(bytes: Uint8Array) {
    try {
      const frame = protocol.decode(bytes);
      if (frame.operation !== sample.name || frame.proof !== undefined) return;
      const reading = sample.parseInput(frame.input);
      if (
        reading.sensor === measurement.sensor &&
        reading.value === measurement.value
      )
        return reading.sequence;
    } catch {
      // Ignore malformed observations without affecting the measured run.
    }
  }
  Bun.udpSocket = (async (options: Options) => {
    if ("connect" in options) {
      const socket = (await bind<"buffer">(
        options,
      )) as Bun.udp.ConnectedSocket<"buffer">;
      source = socket.address;
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        sends++;
        assert.ok(data instanceof Uint8Array);
        const id = sequence(data);
        assert.ok(id !== undefined);
        sent.add(id);
        return send(data);
      };
      return socket;
    }
    const data = options.socket!.data!;
    return bind({
      ...options,
      socket: {
        ...options.socket,
        data(socket, bytes, port, address, flags) {
          if (
            flags.truncated ||
            source?.port !== port ||
            source.address !== address
          ) {
            unexpected++;
            return;
          }
          const id = sequence(bytes);
          if (id === undefined || !accepted.has(id)) {
            unexpected++;
            return;
          }
          received++;
          arrivals.add(id);
          return data(socket, bytes, port, address, flags);
        },
      },
    });
  }) as typeof Bun.udpSocket;
  try {
    await app.listen();
    return await openUdp({ port });
  } finally {
    Bun.udpSocket = bind;
  }
}

function metric(name: string, labels = "") {
  const match = app.metrics.match(
    new RegExp(`^stele_${name}{transport="load"${labels}} (\\d+)$`, "m"),
  );
  assert.ok(match, "Missing metric " + name);
  return Number(match[1]);
}

let activeAtShutdown = 0;
let shutdownMs = 0;
try {
  const client = await open();
  try {
    for (let sequence = 0; sequence < attempted; sequence++) {
      started.push(performance.now());
      try {
        await client.send(sample, { ...measurement, sequence });
        accepted.add(sequence);
      } catch (error) {
        if (!(error instanceof UdpError) || error.code !== "overloaded")
          throw error;
        localRefused++;
      }
      if ((sequence + 1) % 40 === 0) await setImmediate();
    }
    // UDP has no end-of-stream marker. Count unseen IDs as lost at the cutoff.
    const cutoff = AbortSignal.timeout(1_000);
    while ((arrivals.size < accepted.size || !active) && !cutoff.aborted)
      await setImmediate();
    activeAtShutdown = active;
    const start = performance.now();
    const stopping = app.stop();
    release.resolve();
    await stopping;
    shutdownMs = performance.now() - start;
  } finally {
    await client.close();
  }
} finally {
  release.resolve();
  await app.stop();
}

times.sort((a, b) => a - b);
const refused = metric("transport_rejected_total");
const successes = metric(
  "operation_duration_seconds_count",
  ',outcome="success"',
);
const report = {
  attempted,
  accepted: accepted.size,
  localRefused,
  sends,
  retries: sends - sent.size,
  received,
  unexpected,
  duplicates: received - arrivals.size,
  lost: accepted.difference(arrivals).size,
  refused,
  handled: successes,
  handledDuplicates: successes - handled.size,
  handlingFailures: received - refused - successes,
  errors: metric("transport_errors_total"),
  maxInFlight,
  peak,
  activeAtShutdown,
  shutdownMs,
  p95Ms: times[Math.ceil(times.length * 0.95) - 1],
  rssBytes: process.memoryUsage().rss,
  activeOperations: metric("operation_active"),
  activeSessions: metric("transport_active_sessions"),
  queuedMessages: metric("transport_queued_messages"),
  queuedBytes: metric("transport_queued_bytes"),
  pending: app.hasPendingWork(),
};
console.log(JSON.stringify(report));
assert.equal(report.accepted + localRefused, attempted);
assert.equal(sends, attempted);
assert.equal(report.retries, 0);
assert.ok(arrivals.isSubsetOf(accepted));
assert.ok(handled.isSubsetOf(arrivals));
assert.equal(report.handlingFailures, 0);
assert.equal(successes, times.length);
assert.ok(activeAtShutdown > 0 && peak <= maxInFlight);
assert.equal(report.errors, 0);
assert.equal(active + report.activeOperations + report.activeSessions, 0);
assert.equal(report.queuedMessages + report.queuedBytes, 0);
assert.equal(report.pending, false);
