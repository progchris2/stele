import { expect, test, vi } from "vitest";
import {
  assess,
  evaluate,
  matrix,
  type Observation,
  type RecordRow,
  validate,
} from "../scripts/matrix";

const partial: Observation = {
  status: "PERMISSION_DENIED",
  messages: 1,
  initial: true,
  trailers: true,
  valid: true,
};
const served = {
  calls: 1,
  mutations: 0,
  cancelled: 0,
  authHeaders: 0,
  valid: true,
};

test("requires a real client and a server even in collection mode", () => {
  expect(() => evaluate("partial", undefined, served)).toThrow(/client/);
  expect(() => evaluate("partial", partial, undefined)).toThrow(/server/);
});

test("only accepts the final gRPC status after the first valid message", () => {
  expect(evaluate("partial", partial, served)).toBe("pass");
  for (const change of [
    { status: "OK" },
    { messages: 0 },
    { trailers: false },
    { initial: false },
    { valid: false },
  ]) {
    expect(evaluate("partial", { ...partial, ...change }, served)).not.toBe(
      "pass",
    );
  }
});

test("counts application attempts behind a broken connection and rejects credential leaks", () => {
  const lost = {
    ...partial,
    status: "UNAVAILABLE",
    messages: 0,
    initial: false,
    trailers: false,
  };
  expect(
    evaluate("loss", lost, { ...served, mutations: 1, cancelled: 1 }),
  ).toBe("pass");
  expect(
    evaluate("loss", lost, { ...served, calls: 2, mutations: 2, cancelled: 2 }),
  ).not.toBe("pass");
  const once = { ...served, mutations: 1, cancelled: 1, decoded: 1 };
  for (const status of ["CANCELLED", "UNAVAILABLE"])
    expect(
      evaluate("loss", { ...lost, status }, once, "connect-node", "client"),
    ).toBe("pass");
  for (const patch of [
    { status: "OK" },
    { status: "INTERNAL" },
    { messages: 1 },
    { initial: true },
    { trailers: true },
  ])
    expect(
      evaluate("loss", { ...lost, ...patch }, once, "connect-node", "client"),
    ).not.toBe("pass");
  expect(evaluate("unknown-ca", lost, served)).not.toBe("pass");
  expect(evaluate("wrong-name", lost, served)).not.toBe("pass");
  for (const scenario of ["wrong-name", "unknown-ca"] as const) {
    const rejected = { ...lost, tlsFailure: scenario };
    expect(
      evaluate(scenario, rejected, { ...served, calls: 0, decoded: 0 }),
    ).toBe("pass");
    expect(
      evaluate(scenario, rejected, { ...served, calls: 0, decoded: 1 }),
    ).not.toBe("pass");
    expect(
      evaluate(scenario, lost, { ...served, calls: 0, decoded: 0 }),
    ).not.toBe("pass");
  }
});

test("requires the oversized request to reach the server after calibration", () => {
  const client = {
    ...partial,
    status: "RESOURCE_EXHAUSTED",
    messages: 0,
    initial: false,
    trailers: false,
  };
  const server = { ...served, authHeaders: 2, decoded: 1 };
  expect(evaluate("oversize", client, server)).toBe("pass");
  for (const patch of [
    { authHeaders: 1 }, // Only the calibration request reached the server.
    { authHeaders: 3 },
    { calls: 0 },
    { decoded: 2 },
  ])
    expect(evaluate("oversize", client, { ...server, ...patch })).not.toBe(
      "pass",
    );
});

test("requires a live-channel acknowledgement after cancellation or expiry", () => {
  for (const [scenario, status, messages, calls, mutations] of [
    ["watch", "CANCELLED", 2, 3, 1],
    ["deadline", "DEADLINE_EXCEEDED", 1, 1, 0],
  ] as const) {
    const client = { ...partial, status, messages };
    const closed = { ...served, calls, mutations, cancelled: 1 };
    // A disconnect after the local error can produce this final server count.
    expect(evaluate(scenario, client, closed)).not.toBe("pass");
    const live = { ...closed, calls: calls + 1 };
    expect(evaluate(scenario, client, live)).not.toBe("pass");
    expect(evaluate(scenario, { ...client, acknowledged: true }, live)).toBe(
      "pass",
    );
  }
});

test("requires a calibrated incoming credential counter even before decoding", () => {
  const valid = { ...partial, status: "OK" };
  const success = { ...served, mutations: 1, decoded: 1 };
  expect(evaluate("tls", valid, success)).not.toBe("pass");
  expect(evaluate("tls", valid, { ...success, authHeaders: 1 })).toBe("pass");
  for (const scenario of ["wrong-name", "unknown-ca"] as const) {
    const rejected = {
      ...partial,
      status: "UNAVAILABLE",
      tlsFailure: scenario,
      messages: 0,
      initial: false,
      trailers: false,
    };
    const leaked = { ...served, calls: 0, decoded: 0, authHeaders: 1 };
    expect(evaluate(scenario, rejected, leaked)).not.toBe("pass");
  }
});

function report(): RecordRow[] {
  return matrix().map((entry) => {
    const [messages, calls, mutations, cancelled] = {
      reserve: [1, 1, 1, 0],
      watch: [2, 4, 1, 1],
      count: [2, 2, 0, 0],
      duplex: [2, 1, 0, 0],
      partial: [1, 1, 0, 0],
      "cancel-server": [1, 1, 0, 0],
      expired: [0, 0, 0, 0],
      deadline: [1, 2, 0, 1],
      slow: [128, 2, 0, 0],
      loss: [0, 1, 1, 1],
      oversize: [0, 1, 0, 0],
      tls: [1, 1, 1, 0],
      "unknown-ca": [0, 0, 0, 0],
      "wrong-name": [0, 0, 0, 0],
    }[entry.scenario];
    const tlsFailure =
      entry.scenario === "unknown-ca" || entry.scenario === "wrong-name"
        ? entry.scenario
        : undefined;
    return {
      ...entry,
      os: process.platform,
      versions: {
        bun: "1.4.2",
        node: "26.0.0",
        python: "3.14.6",
        grpcio: "1.86.1",
        "grpc-js": "1.14.7",
        "connect-node": "2.4.2",
        protobuf: "7.37.1",
        "ts-proto": "2.25.26",
        "protobuf-es": "2.17.0",
      },
      result: "pass",
      status: entry.expected.split("|")[0],
      ms: 10,
      evidence: {
        client: {
          ...partial,
          messages,
          status: entry.expected.split("|")[0],
          tlsFailure,
          acknowledged:
            entry.scenario === "watch" || entry.scenario === "deadline",
          initial: !tlsFailure && entry.scenario !== "loss",
          trailers: !tlsFailure && entry.scenario !== "loss",
        },
        server: {
          ...served,
          calls,
          mutations,
          cancelled,
          authHeaders: entry.scenario === "oversize" ? 2 : calls,
          decoded: tlsFailure
            ? 0
            : entry.engine === "connect-node" && entry.direction === "server"
              ? 2
              : 1,
        },
      },
    };
  });
}

test("requires each direction on both runtimes in all three trials", () => {
  const rows = report();
  expect(rows).toHaveLength(2 * 2 * 2 * 3 * 14);
  for (const engine of ["grpc-js", "connect-node"]) {
    for (const runtime of ["bun", "node"]) {
      for (const direction of ["client", "server"]) {
        for (const trial of [1, 2, 3]) {
          const cases = rows.filter(
            (r) =>
              r.engine === engine &&
              r.runtime === runtime &&
              r.direction === direction &&
              r.trial === trial,
          );
          expect(cases.map((r) => r.scenario).sort()).toEqual([
            "cancel-server",
            "count",
            "deadline",
            "duplex",
            "expired",
            "loss",
            "oversize",
            "partial",
            "reserve",
            "slow",
            "tls",
            "unknown-ca",
            "watch",
            "wrong-name",
          ]);
        }
      }
    }
  }
  expect(() => validate(rows)).not.toThrow();
  const tampered = report();
  delete tampered[0].evidence.server.decoded;
  expect(() => validate(tampered)).toThrow();
  expect(() => validate(rows.slice(1))).toThrow(/missing/);
  expect(() => validate([rows[1], ...rows.slice(1)])).toThrow(/duplicate/);
  for (const patch of [
    { evidence: undefined },
    { evidence: { client: partial, server: served } },
    { result: "skipped" },
    { status: "UNKNOWN" },
    { ms: -1 },
    { versions: {} },
    { scenario: "unexpected" },
  ]) {
    expect(() =>
      validate([{ ...rows[0], ...patch } as RecordRow, ...rows.slice(1)]),
    ).toThrow();
  }
});

test("qualifies only Connect-Node from a complete comparison", () => {
  const rows = report();
  expect(assess(rows)).toEqual(["connect-node"]);
  for (const engine of ["grpc-js", "connect-node"]) {
    expect(() => assess(rows.filter((r) => r.engine !== engine))).toThrow(
      /missing/,
    );
  }
});

test("never exempts a failed Connect-Node trial or Node control", () => {
  const fail = (row: RecordRow): RecordRow => {
    const source = row.evidence;
    if (!source) throw new Error("test fixture missing evidence");
    return {
      ...row,
      result: "status",
      status: "UNKNOWN",
      evidence: { ...source, client: { ...source.client, status: "UNKNOWN" } },
    };
  };
  for (const engine of ["grpc-js", "connect-node"]) {
    for (const runtime of ["bun", "node"]) {
      const rows = report().map((row) =>
        row.engine === engine &&
        row.runtime === runtime &&
        row.direction === "client" &&
        row.scenario === "reserve" &&
        row.trial === 1
          ? fail(row)
          : row,
      );
      const reviewed = new Set([`${engine}/client/reserve/status/UNKNOWN`]);
      expect(() => assess(rows)).toThrow(/unqualified measurement/);
      if (engine === "grpc-js" && runtime === "bun") {
        expect(assess(rows, reviewed)).toEqual(["connect-node"]);
      } else {
        expect(() => assess(rows, reviewed)).toThrow(/unqualified measurement/);
      }
    }
  }
});

test.each(["grpc-js", "connect-node"] as const)(
  "probes both %s roles against grpcio and checks port release",
  async (engine) => {
    const { exercise, fixtures } = await import("../scripts/experiment");
    const fixture = fixtures();
    try {
      for (const direction of ["client", "server"] as const) {
        const row = await exercise(
          {
            engine,
            runtime: "node",
            direction,
            trial: 1,
            scenario: "partial",
            mode: "WatchStock",
            expected: "PERMISSION_DENIED",
          },
          fixture,
        );
        expect(row.result).toBe("pass");
        expect(row.status).toBe("PERMISSION_DENIED");
      }
    } finally {
      fixture.dispose();
    }
  },
  40000,
);

test("preserves grpc-js TLS diagnostics under either Node DNS order", async () => {
  const { exercise, fixtures } = await import("../scripts/experiment");
  const fixture = fixtures();
  try {
    const entries = matrix().filter(
      (r) =>
        r.engine === "grpc-js" &&
        r.runtime === "node" &&
        r.direction === "client" &&
        r.trial === 1 &&
        ["tls", "unknown-ca", "wrong-name"].includes(r.scenario),
    );
    expect(entries).toHaveLength(3);
    for (const order of ["ipv4first", "ipv6first"]) {
      vi.stubEnv("NODE_OPTIONS", `--dns-result-order=${order}`);
      for (const entry of entries) {
        const row = await exercise(entry, fixture);
        const { client, server } = row.evidence;
        const trusted = entry.scenario === "tls";
        expect(client.tlsFailure, `${order} ${entry.scenario}`).toBe(
          trusted ? undefined : entry.scenario,
        );
        expect(server.authHeaders).toBe(trusted ? 1 : 0);
        expect(row.result).toBe("pass");
      }
    }
  } finally {
    vi.unstubAllEnvs();
    fixture.dispose();
  }
}, 40000);

test("keeps local transport codes distinct from received gRPC trailers", () => {
  const cases = matrix().filter(
    (r) =>
      r.engine === "connect-node" &&
      r.runtime === "node" &&
      r.direction === "client" &&
      r.trial === 1,
  );
  const statuses = Object.fromEntries(
    cases.map((c) => [c.scenario, c.expected]),
  );
  expect(statuses).toMatchObject({
    loss: "CANCELLED|UNAVAILABLE",
    "unknown-ca": "INTERNAL",
    "wrong-name": "INTERNAL",
    "cancel-server": "CANCELLED",
    partial: "PERMISSION_DENIED",
  });
});

test.each(["grpc-js", "connect-node"] as const)(
  "checks live cancellation and incoming TLS metadata in both %s roles",
  async (engine) => {
    const { exercise, fixtures } = await import("../scripts/experiment");
    const fixture = fixtures();
    try {
      for (const direction of ["client", "server"] as const) {
        for (const scenario of [
          "watch",
          "deadline",
          "tls",
          "unknown-ca",
          "wrong-name",
        ] as const) {
          const entry = matrix().find(
            (r) =>
              r.engine === engine &&
              r.direction === direction &&
              r.scenario === scenario &&
              r.runtime === "bun",
          );
          if (!entry) throw new Error("missing probe");
          const row = await exercise(entry, fixture);
          expect(row.result).toBe("pass");
          if (scenario === "watch" || scenario === "deadline") {
            expect(row.evidence.client.acknowledged).toBe(true);
            expect(row.evidence.server.calls).toBe(
              scenario === "watch" ? 4 : 2,
            );
          } else {
            expect(row.evidence.server.authHeaders).toBe(
              scenario === "tls" ? 1 : 0,
            );
          }
        }
      }
    } finally {
      fixture.dispose();
    }
  },
  70000,
);

test("requires three Stele trials per direction for each supported RPC", async () => {
  const { steleMatrix } = await import("../scripts/matrix");
  const entries = steleMatrix();
  expect(entries).toHaveLength(84);
  for (const role of ["client", "server"]) {
    for (const trial of [1, 2, 3]) {
      const group = entries.filter(
        (row) => row.direction === role && row.trial === trial,
      );
      expect(group.map((row) => row.scenario).sort()).toEqual([
        "cancel-server",
        "count",
        "deadline",
        "duplex",
        "expired",
        "loss",
        "oversize",
        "partial",
        "reserve",
        "slow",
        "tls",
        "unknown-ca",
        "watch",
        "wrong-name",
      ]);
      for (const entry of group) {
        expect(entry.engine).toBe("stele");
        expect(entry.runtime).toBe("bun");
        expect(["Reserve", "WatchStock", "CountStock", "CheckStock"]).toContain(
          entry.mode,
        );
      }
      expect(group.filter((entry) => entry.mode === "WatchStock")).toHaveLength(
        5,
      );
      expect(group.find((entry) => entry.scenario === "count")?.mode).toBe(
        "CountStock",
      );
      expect(group.find((entry) => entry.scenario === "duplex")?.mode).toBe(
        "CheckStock",
      );
    }
  }
  expect(matrix()).toHaveLength(336);
});

test("requires complete authenticated exchanges in both Stele streaming directions", () => {
  for (const role of ["client", "server"] as const) {
    for (const scenario of ["count", "duplex"] as const) {
      const calls = scenario === "count" ? 2 : 1;
      const client = {
        ...partial,
        status: "OK",
        messages: scenario === "count" ? 2 : 64,
      };
      const server = { ...served, calls, authHeaders: calls };
      expect(evaluate(scenario, client, server, "stele", role)).toBe("pass");
      for (const change of [
        { messages: client.messages - 1 },
        { trailers: false },
        { initial: false },
        { valid: false },
      ]) {
        expect(
          evaluate(scenario, { ...client, ...change }, server, "stele", role),
        ).not.toBe("pass");
      }
      expect(
        evaluate(
          scenario,
          client,
          { ...server, authHeaders: 0 },
          "stele",
          role,
        ),
      ).toBe("metadata");
    }
  }
});

test("requires isolated access, cancellation and restart for Stele watch", () => {
  const observed = {
    ...partial,
    status: "CANCELLED",
    messages: 2,
    acknowledged: true,
    tenantDenied: true,
  };
  const running = {
    ...served,
    calls: 4,
    mutations: 1,
    cancelled: 1,
    authHeaders: 5,
    restarted: true,
  };
  for (const role of ["client", "server"] as const) {
    expect(evaluate("watch", observed, running, "stele", role)).toBe("pass");
    for (const change of [
      { acknowledged: false },
      { tenantDenied: false },
      { messages: 1 },
    ]) {
      expect(
        evaluate("watch", { ...observed, ...change }, running, "stele", role),
      ).not.toBe("pass");
    }
    for (const change of [
      { cancelled: 0 },
      { authHeaders: 4 },
      { mutations: 2 },
    ]) {
      expect(
        evaluate("watch", observed, { ...running, ...change }, "stele", role),
      ).not.toBe("pass");
    }
  }
  expect(
    evaluate(
      "watch",
      observed,
      { ...running, restarted: false },
      "stele",
      "server",
    ),
  ).not.toBe("pass");
});

function lostSteleResponse() {
  const lost = {
    ...partial,
    status: "UNAVAILABLE",
    messages: 0,
    initial: false,
    trailers: false,
  };
  const once = {
    ...served,
    mutations: 1,
    cancelled: 1,
    decoded: 1,
    authHeaders: 1,
  };
  return { lost, once };
}

test("requires actual uncertainty after losing a Stele command response", () => {
  const { lost, once } = lostSteleResponse();
  expect(evaluate("loss", lost, once, "stele", "client")).not.toBe("pass");
  const uncertain = { ...lost, indeterminate: true };
  expect(evaluate("loss", uncertain, once, "stele", "client")).toBe("pass");
  expect(
    evaluate("loss", uncertain, { ...once, calls: 2 }, "stele", "client"),
  ).not.toBe("pass");
  expect(
    evaluate("loss", uncertain, { ...once, mutations: 2 }, "stele", "server"),
  ).not.toBe("pass");
});

test.each(["client", "server"] as const)(
  "detects a repeated Stele %s attempt before the handler after response loss",
  (direction) => {
    const { lost, once } = lostSteleResponse();
    const client =
      direction === "client" ? { ...lost, indeterminate: true } : lost;
    expect(evaluate("loss", client, once, "stele", direction)).toBe("pass");
    for (const count of [2, 0]) {
      expect(
        evaluate(
          "loss",
          client,
          { ...once, authHeaders: count },
          "stele",
          direction,
        ),
      ).toBe("metadata");
      expect(
        evaluate(
          "loss",
          client,
          { ...once, decoded: count },
          "stele",
          direction,
        ),
      ).toBe("decoder");
    }
  },
);
