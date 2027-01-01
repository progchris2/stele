import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
} from "stele-core";
import { udp, type Datagram } from "stele-udp";
import { openUdp } from "stele-udp/client";

export interface Sample {
  sensor: string;
  sequence: number;
  value: number;
}

export const sample: Datagram<Sample> = {
  name: "sample",
  parseInput(raw) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 3 ||
      !("sensor" in raw) ||
      typeof raw.sensor !== "string" ||
      !raw.sensor.trim() ||
      !("sequence" in raw) ||
      typeof raw.sequence !== "number" ||
      !Number.isSafeInteger(raw.sequence) ||
      !("value" in raw) ||
      typeof raw.value !== "number" ||
      !Number.isFinite(raw.value)
    )
      throw new TypeError("Invalid sample");
    return { sensor: raw.sensor, sequence: raw.sequence, value: raw.value };
  },
};

export function telemetryDemo(
  onBound: (port: number) => void,
  record: (sample: Sample) => void,
): Application {
  class RecordSample extends OperationHandler<Sample, void> {
    async handle(reading: Sample): Promise<void> {
      await record(reading);
    }
  }
  class Telemetry extends Application {}
  return new Telemetry({
    config: new ConfigService({ METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    transports: [
      udp({
        name: "telemetry",
        port: 0,
        onBound,
        authenticate: "public",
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
}

if (import.meta.main) {
  let port = 0;
  const observed = Promise.withResolvers<void>();
  const app = telemetryDemo(
    (bound) => (port = bound),
    () => observed.resolve(),
  );
  try {
    await app.listen();
    const client = await openUdp({ port });
    try {
      await client.send(sample, { sensor: "oven", sequence: 3, value: 21.5 });
      // Local acceptance does not imply the server saw the packet.
      const timer = setTimeout(
        () => observed.reject(new Error("No measurement received")),
        2_000,
      );
      try {
        await observed.promise;
        console.log("Server observed a measurement");
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await client.close();
    }
  } finally {
    await app.stop();
  }
}
