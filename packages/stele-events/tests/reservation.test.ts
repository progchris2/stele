import {
  type Application,
  InMemoryLoggerAdapter,
  Logger,
  ServiceOverride,
} from "stele-core";
import { DatabaseService, type DatabaseSession } from "stele-database";
import { expect, it } from "vitest";
import {
  reservationDemo,
  type AvailabilitySink,
} from "../examples/reservation";

function reserve(app: Application, session: string, body = '{"sku":"A"}') {
  return app.fetch(
    new Request("http://demo/reserve", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-demo-session": session,
      },
      body,
    }),
  );
}

function deliveryRecorder() {
  const sent: Parameters<AvailabilitySink["send"]>[] = [];
  const sink: AvailabilitySink = {
    async send(...args) {
      sent.push(args);
    },
  };
  return { sent, sink };
}

it("sends one public availability per confirmed reservation", async () => {
  const { sent, sink } = deliveryRecorder();
  const app = reservationDemo(sink);
  try {
    await app.start();
    expect(app.port).toBeUndefined();
    const responses = await Promise.all([
      reserve(app, "demo-alice"),
      reserve(app, "demo-bob"),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const receipts = await Promise.all(
      responses.map((response) => response.json()),
    );
    expect(receipts).toHaveLength(2);
    expect(receipts).toEqual(
      expect.arrayContaining([
        { sku: "A", confirmed: true, remaining: 0 },
        { sku: "A", confirmed: false, remaining: 0 },
      ]),
    );
    expect(sent).toEqual([["north", { sku: "A", remaining: 0 }]]);
    expect(await (await reserve(app, "demo-carol")).json()).toEqual({
      sku: "A",
      confirmed: true,
      remaining: 0,
    });
    expect(sent).toEqual([
      ["north", { sku: "A", remaining: 0 }],
      ["south", { sku: "A", remaining: 0 }],
    ]);
  } finally {
    await app.stop();
  }
});

it("rejects invalid sessions and reservation bodies before writing stock", async () => {
  const { sent, sink } = deliveryRecorder();
  const app = reservationDemo(sink);
  try {
    await app.start();
    expect((await reserve(app, "unknown")).status).toBe(401);
    for (const body of [
      '{"sku":"A","tenant":"south"}',
      '{"sku":"A","subject":"bob"}',
      '{"sku":"B"}',
      "null",
      '[{"sku":"A"}]',
      "bad json",
    ]) {
      expect((await reserve(app, "demo-alice", body)).status).toBe(400);
    }
    expect(sent).toEqual([]);
    for (const session of ["demo-alice", "demo-carol"]) {
      expect(await (await reserve(app, session)).json()).toEqual({
        sku: "A",
        confirmed: true,
        remaining: 0,
      });
    }
  } finally {
    await app.stop();
  }
});

it("does not notify on rollback", async () => {
  class FailFirstReservation extends DatabaseService {
    private failNext = true;
    override transaction<T>(
      work: (tx: DatabaseSession) => Promise<T>,
    ): Promise<T> {
      return super.transaction(async (tx) => {
        const receipt = await work(tx);
        if (this.failNext) {
          this.failNext = false;
          await tx.query("INSERT INTO missing_table VALUES (1)");
        }
        return receipt;
      });
    }
  }
  const { sent, sink } = deliveryRecorder();
  const app = reservationDemo(sink, [
    new ServiceOverride(DatabaseService, FailFirstReservation),
  ]);
  try {
    await app.start();
    expect((await reserve(app, "demo-alice")).status).toBe(500);
    expect(sent).toEqual([]);
    expect(await (await reserve(app, "demo-bob")).json()).toEqual({
      sku: "A",
      confirmed: true,
      remaining: 0,
    });
    expect(sent).toEqual([["north", { sku: "A", remaining: 0 }]]);
  } finally {
    await app.stop();
  }
});

it("keeps the receipt when the sink fails", async () => {
  const log = new InMemoryLoggerAdapter("error");
  class TestLogger extends Logger {
    constructor() {
      super(log);
    }
  }
  let attempts = 0;
  const app = reservationDemo(
    {
      async send() {
        attempts++;
        throw new Error("private sink error for alice in north, SKU A");
      },
    },
    [new ServiceOverride(Logger, TestLogger)],
  );
  try {
    await app.start();
    const purchased = await reserve(app, "demo-alice");
    expect(purchased.status).toBe(200);
    expect(await purchased.json()).toEqual({
      sku: "A",
      confirmed: true,
      remaining: 0,
    });
    expect(await (await reserve(app, "demo-bob")).json()).toEqual({
      sku: "A",
      confirmed: false,
      remaining: 0,
    });
    expect(attempts).toBe(1);
    expect(log.entries).toEqual([
      {
        level: "error",
        message: "Availability delivery failed after commit",
        timestamp: expect.any(String),
      },
    ]);
  } finally {
    await app.stop();
  }
});
